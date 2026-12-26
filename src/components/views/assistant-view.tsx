"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, ArrowUp, Bot, Check, Copy, Gauge, Loader2, Network, RotateCcw, ShieldCheck, Sparkles, Wrench } from "lucide-react";
import Markdown from "@/components/markdown";
import { Card, Chip, EmptyState, Segmented } from "@/components/ui";
import type { ModelT } from "./types";
import type { AIEvidenceStatus } from "@/lib/ai";

type Mode = "architect" | "optimizer" | "operations";
type Evidence = AIEvidenceStatus | "unverified" | "unavailable";
type Msg = { q: string; a: string; cites: string[]; mode: string; engine: string; evidence: Evidence; providerFallback: boolean };
type AssistantScope = { projectId: string; scanId: string; versionId: string };
type AssistantProps = { scope: AssistantScope | null; model: ModelT | null; onOpenHandoff?: () => void };
const PROVIDER_WARNING = "Provider explanation — unverified. The app has not validated the claims or references in this answer.";
const UNKNOWN_WARNING = "Unverified response — no trustworthy evidence label was returned.";
const isUnverified = (evidence: Evidence) => evidence === "provider-unverified" || evidence === "unverified";
const evidenceWarning = (evidence: Evidence) => evidence === "provider-unverified" ? PROVIDER_WARNING : UNKNOWN_WARNING;

const MODES: Record<Mode, { label: string; icon: typeof Network; blurb: string; prompts: string[] }> = {
  architect: { label: "Architecture", icon: Network, blurb: "Topology, hubs, integrity rules and normalization trade-offs.", prompts: ["Perform an architectural & bottleneck audit", "Which entities are the primary join/delete hubs?", "Evaluate normalization vs document embedding for this schema"] },
  optimizer: { label: "Query & indexes", icon: Gauge, blurb: "Index selectivity, compound key order and redundancy.", prompts: ["Analyze index selectivity, redundancy & missing covering indexes", "Which indexes look redundant?", "Explain compound index ordering for this schema"] },
  operations: { label: "Operations", icon: Wrench, blurb: "Online DDL, lock budgets, partitioning and rollback.", prompts: ["Generate a zero-downtime online migration strategy", "Design a partitioning and sharding roadmap for 100M+ rows", "Identify high-risk failure modes & lock contention"] },
};

export default function AssistantView({ scope, model, onOpenHandoff }: AssistantProps) {
  if (!scope || !model) return <EmptyState icon={Bot} title="The assistant needs a schema" hint="Select an analyzed schema version to review its captured metadata and findings." />;
  // A new authorized capture gets a fresh conversation; in-flight responses
  // from another selection cannot reappear after the scope changes.
  return <AssistantConversation key={JSON.stringify([scope.projectId, scope.scanId, scope.versionId])} scope={scope} model={model} onOpenHandoff={onOpenHandoff} />;
}

function AssistantConversation({ scope, model, onOpenHandoff }: { scope: AssistantScope; model: ModelT; onOpenHandoff?: () => void }) {
  const [mode, setMode] = useState<Mode>("architect");
  const [q, setQ] = useState("");
  const [log, setLog] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<number | null>(null);
  const [provider, setProvider] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const pendingRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/ai", { signal: controller.signal }).then(async (r) => {
      const data = await r.json();
      if (!controller.signal.aborted && r.ok && typeof data.provider === "string") setProvider(data.provider);
    }).catch(() => undefined);
    return () => { controller.abort(); pendingRef.current?.abort(); };
  }, []);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [log, busy]);

  function resetConversation() {
    pendingRef.current?.abort();
    pendingRef.current = null;
    setBusy(false);
    setLog([]);
  }

  async function ask(text?: string) {
    const question = (text ?? q).trim();
    if (!question || pendingRef.current) return;
    const controller = new AbortController();
    pendingRef.current = controller;
    setBusy(true); setQ("");
    const appendUnavailable = (answer: string) => setLog((l) => [...l, { q: question, a: answer, cites: [], mode: MODES[mode].label, engine: "—", evidence: "unavailable", providerFallback: false }]);
    try {
      const response = await fetch("/api/v1/ai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...scope, question, modelType: mode }), signal: controller.signal });
      const r = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok || typeof r.answer !== "string") {
        appendUnavailable(typeof r.error === "string" ? r.error : "No answer returned.");
      } else if (r.scope?.projectId !== scope.projectId || r.scope?.scanId !== scope.scanId || r.scope?.versionId !== scope.versionId) {
        appendUnavailable("This response did not match the selected capture. Please try again.");
      } else {
        const ruleGrounded = r.evidenceStatus === "rule-grounded" && r.grounded === true && r.model?.engine === "built-in";
        const evidence: Evidence = ruleGrounded ? "rule-grounded" : r.evidenceStatus === "provider-unverified" && r.grounded === false ? "provider-unverified" : "unverified";
        // An absent/older or contradictory evidence label cannot promote
        // model-reported references into application citations.
        const cites = ruleGrounded && Array.isArray(r.citations) ? r.citations.filter((c: unknown): c is string => typeof c === "string") : [];
        setLog((l) => [...l, { q: question, a: r.answer, cites, mode: typeof r.model?.name === "string" ? r.model.name : MODES[mode].label, engine: typeof r.model?.engine === "string" ? r.model.engine : "—", evidence, providerFallback: ruleGrounded && r.providerFallback === true }]);
      }
    } catch {
      if (!controller.signal.aborted) appendUnavailable("The assistant could not be reached. Try again in a moment.");
    } finally {
      if (pendingRef.current === controller) {
        pendingRef.current = null;
        if (!controller.signal.aborted) { setBusy(false); inputRef.current?.focus(); }
      }
    }
  }

  const M = MODES[mode];

  return (
    <div className="grid gap-4 xl:grid-cols-[300px_1fr]">
      <div className="space-y-4">
        <Card>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">Mode</div>
          <div className="mt-2 space-y-1.5">
            {(Object.keys(MODES) as Mode[]).map((k) => { const I = MODES[k].icon; const on = k === mode; return (
              <button key={k} onClick={() => setMode(k)} aria-pressed={on} className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition ${on ? "border-indigo-400/50 bg-indigo-500/[.07]" : "border-line hover:bg-muted"}`}>
                <div className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${on ? "bg-indigo-600 text-white" : "bg-muted text-ink-muted"}`}><I size={15} /></div>
                <div><div className="text-[13px] font-semibold text-ink">{MODES[k].label}</div><div className="mt-0.5 text-[11px] leading-4 text-ink-muted">{MODES[k].blurb}</div></div>
              </button>); })}
          </div>
        </Card>
        <Card>
          <div className="flex items-center gap-2 text-xs font-semibold text-ink"><ShieldCheck size={14} className="text-ink-muted" />Answer evidence</div>
          <p className="mt-1.5 text-[11px] leading-5 text-ink-muted">Built-in answers use captured metadata and rule findings. Project architecture context may summarize other captures. If configured, a provider receives your question and metadata, and its generated explanations are unverified. The assistant does not retrieve source rows.</p>
          <div className="mt-3 flex items-center gap-2 text-[11px] text-ink-muted">Configured engine: <Chip className="bg-muted text-ink ring-line">{provider === "built-in" ? "Built-in rules" : provider ?? "Unknown"}</Chip></div>
        </Card>
        {onOpenHandoff && (
          <Card className="bg-gradient-to-br from-indigo-500/10 to-violet-500/5">
            <div className="flex items-center gap-2 text-xs font-bold text-ink"><Sparkles size={14} className="text-indigo-500" />Use ChatGPT / Claude / Cursor</div>
            <p className="mt-1.5 text-[11px] leading-5 text-ink-muted">Have a ChatGPT Plus, Claude Pro or Cursor subscription instead of an API key? Export a portable Skill or Prompt Pack and verify its reply back here.</p>
            <button onClick={onOpenHandoff} className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 py-2 text-xs font-bold text-white hover:bg-indigo-500">Open AI Handoff <ArrowRight size={12} /></button>
          </Card>
        )}
      </div>

      <Card padded={false} className="flex h-[calc(100vh-13rem)] min-h-[520px] flex-col overflow-hidden">
        <div className="flex items-center gap-3 border-b border-line px-5 py-3">
          <div className="min-w-0"><div className="text-sm font-bold text-ink">Ask about <span className="font-mono">{model.database}</span></div><div className="text-[11px] text-ink-muted">{model.entities.length} entities · {model.relationships.length} relationships · mode: {M.label}</div></div>
          {log.length > 0 && <button onClick={resetConversation} className="ml-auto flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-ink-muted hover:bg-muted hover:text-ink"><RotateCcw size={13} />New conversation</button>}
        </div>
        <div className="scroll-thin flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {log.length === 0 && !busy && (
            <div className="mx-auto flex max-w-lg flex-col items-center pt-8 text-center">
              <div className="grid h-12 w-12 place-items-center rounded-2xl bg-indigo-500/10 text-indigo-500"><M.icon size={22} /></div>
              <h3 className="mt-4 font-bold text-ink">{M.label} questions</h3>
              <p className="mt-1 text-sm text-ink-muted">{M.blurb}</p>
              <div className="mt-6 grid w-full gap-2">{M.prompts.map((p) => <button key={p} onClick={() => ask(p)} className="rounded-xl border border-line bg-muted/40 px-4 py-3 text-left text-[13px] text-ink transition hover:border-indigo-400/50 hover:bg-indigo-500/[.05]">{p}</button>)}</div>
            </div>
          )}
          <AnimatePresence initial={false}>
            {log.map((m, i) => (
              <motion.div key={i} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="space-y-3">
                <div className="ml-auto w-fit max-w-[80%] rounded-2xl rounded-br-md bg-indigo-600 px-4 py-2.5 text-sm text-white">{m.q}</div>
                <div className="max-w-[92%] rounded-2xl rounded-bl-md border border-line bg-muted/40 p-4">
                  <div className="mb-3 flex items-center gap-2 text-[11px] text-ink-muted"><Bot size={13} className="text-indigo-500" /><span className="font-semibold text-ink">{m.mode}</span><span>· {m.engine === "built-in" ? "built-in" : m.engine}</span><button onClick={() => { navigator.clipboard?.writeText(isUnverified(m.evidence) ? `${evidenceWarning(m.evidence)}\n\n${m.a}` : m.a); setCopied(i); setTimeout(() => setCopied(null), 1500); }} className="ml-auto flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-elevated hover:text-ink">{copied === i ? <Check size={12} /> : <Copy size={12} />}{copied === i ? "Copied" : "Copy"}</button></div>
                  {isUnverified(m.evidence) && <p className="mb-3 rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-xs font-medium text-ink">{evidenceWarning(m.evidence)}</p>}
                  {m.evidence === "rule-grounded" && <p className="mb-3 text-[11px] text-ink-muted">{m.providerFallback ? "Configured provider unavailable; using built-in rules. " : ""}Rule-generated assessment from captured metadata and findings, not live verification.</p>}
                  <Markdown source={m.a} />
                  {m.evidence === "rule-grounded" && m.cites.length > 0 && <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-line pt-3"><span className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">Captured / rule references</span>{m.cites.map((c, j) => <Chip key={j} className="bg-elevated font-mono text-ink ring-line">{c}</Chip>)}</div>}
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
          {busy && <div className="flex items-center gap-2 text-xs text-ink-muted"><Loader2 size={14} className="animate-spin text-indigo-500" />Analyzing the schema…</div>}
          <div ref={endRef} />
        </div>
        <div className="border-t border-line p-3">
          <div className="flex items-end gap-2 rounded-2xl border border-line bg-elevated p-2 focus-within:border-indigo-400 focus-within:ring-4 focus-within:ring-indigo-500/10">
            <textarea ref={inputRef} rows={1} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); } }} placeholder={`Ask about ${model.database} — Enter to send, Shift+Enter for a new line`} aria-label="Question" className="max-h-40 min-h-[36px] flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-ink outline-none placeholder:text-ink-muted/70" />
            <button onClick={() => ask()} disabled={busy || !q.trim()} aria-label="Send" className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-indigo-600 text-white transition hover:bg-indigo-500 disabled:opacity-40"><ArrowUp size={16} /></button>
          </div>
          <div className="mt-2 px-1"><Segmented<Mode> layoutId="assistant-mode" value={mode} onChange={setMode} options={(Object.keys(MODES) as Mode[]).map((k) => ({ value: k, label: MODES[k].label }))} /></div>
        </div>
      </Card>
    </div>
  );
}
