"""Rebuild the inline model in index.html from original orthographic geometry.

No packages or network. Three distinct store materials meet a canonical
model and a review sheet. Everything is illustrative metadata, not actual
schema contents or measured findings. All points share one 3D projection.
"""
from __future__ import annotations

import math
from pathlib import Path
import sys

O = []
def emit(s): O.append(s)
AX, AY, BX, BY = .93, -.25, .44, .59

def pt(u,v,z): return 51 + AX*u + BX*v, 276 + AY*u + BY*v-z

def xy(p): return f"{p[0]:.1f},{p[1]:.1f}"
def points(*p): return ' '.join(xy(pt(*xyz)) for xyz in p)
def path(*p): return 'M'+' L'.join(xy(pt(*xyz)) for xyz in p)
def face(u,v,z):
    x,y=pt(u,v,z)
    return f'matrix({AX} {AY} {BX} {BY} {x:.2f} {y:.2f})'
def vertical(u,v,z):
    x,y=pt(u,v,z)
    return f'matrix({AX} {AY} 0 1 {x:.2f} {y:.2f})'
def polygon(p,fill,stroke='none',opacity=1):
    emit(f'<polygon points="{points(*p)}" fill="{fill}" stroke="{stroke}" stroke-width=".8" opacity="{opacity}" stroke-linejoin="round"/>')
def line(p,stroke,width=1,extras=''):
    emit(f'<path d="{path(*p)}" stroke="{stroke}" stroke-width="{width}" fill="none" stroke-linecap="round" stroke-linejoin="round" {extras}/>')
def plane(u,v,z,w,d,fill,stroke='none',r=0,extra=''):
    emit(f'<g transform="{face(u,v,z)}"><rect width="{w}" height="{d}" rx="{r}" fill="{fill}" stroke="{stroke}" stroke-width=".9" {extra}/></g>')
def box(u,v,z,w,d,t,top,front,side,edge):
    polygon([(u,v+d,z),(u+w,v+d,z),(u+w,v+d,z-t),(u,v+d,z-t)],front)
    polygon([(u+w,v,z),(u+w,v+d,z),(u+w,v+d,z-t),(u+w,v,z-t)],side)
    polygon([(u,v,z),(u+w,v,z),(u+w,v+d,z),(u,v+d,z)],top,edge)
    line([(u,v+d,z-.7),(u+w,v+d,z-.7)],edge,1.2)
def upright(u,v,z,w,h,depth,top,front,side,edge):
    # Front plane at v+depth faces the viewer; top/back edge is lit.
    polygon([(u,v,z),(u+w,v,z),(u+w,v+depth,z),(u,v+depth,z)],top,edge)
    polygon([(u+w,v,z),(u+w,v+depth,z),(u+w,v+depth,z-h),(u+w,v,z-h)],side,edge)
    polygon([(u,v+depth,z),(u+w,v+depth,z),(u+w,v+depth,z-h),(u,v+depth,z-h)],front,edge)
def front(u,v,z): return vertical(u,v,z)
def cylinder(u,v,z,r,h,top,side,edge):
    # Top and front curved wall use identical projected circle samples. Camera
    # sees the v-positive crescent; the gradient models a lit metal/glass wall.
    arc=[]
    # y direction in projected image is gradient (-.25,.59) in world XY.
    start=math.atan2(BY,AY)-math.pi/2
    for i in range(33):
        a=start+i*math.pi/32
        arc.append((u+r*math.cos(a),v+r*math.sin(a),z))
    rim=[(x,y,z-h) for x,y,z in reversed(arc)]
    polygon(arc+rim,side)
    emit(f'<g transform="{face(u,v,z)}"><circle r="{r}" fill="{top}" stroke="{edge}" stroke-width="1.1"/></g>')
    line(arc,edge,1.03)
def anchor(u,v,z,color):
    x,y=pt(u,v,z)
    emit(f'<circle cx="{x:.2f}" cy="{y:.2f}" r="3.4" fill="{color}" stroke="#152631" stroke-width="1.1"/>')
def curve(p,color,stage):
    line(p,color,4.8,'opacity=".11"')
    line(p,color,1.8,f'class="signal {stage}-signal" stroke-dasharray="5.5 4.5"')
    anchor(*p[0],color);anchor(*p[-1],color)

def model():
    emit('''<svg class="model-svg" viewBox="0 58 690 362" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="model-title model-description" focusable="false">
      <title id="model-title">A three-dimensional database architecture workbench</title>
      <desc id="model-description">An illustrative PostgreSQL cylinder, MongoDB document stack and Redis cache connect to a canonical schema model and a review sheet carrying schema evidence and review-only migration. This is a fictional diagram, not a real database or generated analysis.</desc>
      <defs>
        <linearGradient id="base" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#30333d"/><stop offset="1" stop-color="#171b23"/></linearGradient>
        <linearGradient id="blue" x1="0" x2="1" y1="1" y2="0"><stop stop-color="#214e80"/><stop offset=".48" stop-color="#3f93ce"/><stop offset="1" stop-color="#1e5c94"/></linearGradient>
        <linearGradient id="bluewall" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#17334f"/><stop offset=".36" stop-color="#4a99d4"/><stop offset=".72" stop-color="#266095"/><stop offset="1" stop-color="#163e69"/></linearGradient>
        <linearGradient id="doc" x1="0" y1="1" x2="1" y2="0"><stop stop-color="#295d58"/><stop offset=".6" stop-color="#58ae93"/><stop offset="1" stop-color="#9de8c8"/></linearGradient>
        <linearGradient id="cache" x1="0" y1="1" x2="1" y2="0"><stop stop-color="#864d44"/><stop offset=".6" stop-color="#c87b65"/><stop offset="1" stop-color="#f1b28a"/></linearGradient>
        <linearGradient id="glass" x1="0" y1="1" x2="1" y2="0"><stop stop-color="#242843"/><stop offset=".36" stop-color="#393768"/><stop offset="1" stop-color="#6358a3"/></linearGradient>
        <linearGradient id="receipt" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#effcf1"/><stop offset=".48" stop-color="#c6ebcc"/><stop offset="1" stop-color="#9adfc8"/></linearGradient>
        <radialGradient id="halo"><stop stop-color="#8581dd" stop-opacity=".22"/><stop offset="1" stop-color="#8581dd" stop-opacity="0"/></radialGradient>
        <filter id="shadow" x="-30%" y="-40%" width="160%" height="180%"><feGaussianBlur stdDeviation="10"/></filter>
      </defs>
      <g aria-hidden="true">''')
    emit('<ellipse cx="352" cy="251" rx="300" ry="168" fill="url(#halo)" opacity=".5"/>')
    plane(1,4,-22,565,213,"#080a0e",extra='filter="url(#shadow)" opacity=".85"')
    box(0,0,-3,565,208,11,'url(#base)','#171b24','#262834','#686c7c')
    plane(8,8,-2,549,192,"none","#515664",4)
    for u in range(16,560,24): line([(u,8,-1),(u,200,-1)],"#646b80",.55,'opacity=".18"')
    for v in range(15,200,24): line([(8,v,-1),(557,v,-1)],"#646b80",.55,'opacity=".18"')
    for u in (195,385): line([(u,13,0),(u,196,0)],"#777b91",1,'stroke-dasharray="2.5 6" opacity=".48"')
    # Screws and board rails make a readable single physical model rather than
    # unrelated floating cards.
    for u,v in ((10,10),(555,10),(10,198),(555,198)):
        plane(u-2,v-2,0,4,4,"#a2a6b3","#a2a6b3",1)
    line([(14,202,-7),(550,202,-7)],"#737887",.55,'opacity=".35"')
    emit('<g class="stage-outline capture-outline">')
    plane(14,12,0,176,184,"#5077bc","#80bafa",3,extra='fill-opacity=".08" stroke-opacity=".58"')
    emit('</g><g class="stage-outline model-outline">')
    plane(202,12,0,177,184,"#8d70e9","#af9dfd",3,extra='fill-opacity=".11" stroke-opacity=".72"')
    emit('</g><g class="stage-outline review-outline">')
    plane(392,12,0,158,184,"#55c29a","#91e0c2",3,extra='fill-opacity=".08" stroke-opacity=".64"')
    emit('</g>')
    # Links across the board. These represent metadata handoffs; no traffic or
    # measurements are claimed. The color travels with the chosen stage.
    curve([(99,72,4),(181,72,4),(206,102,4),(235,102,4)],"#78caff","capture")
    curve([(155,53,5),(182,53,5),(208,88,5),(235,88,5)],"#82dbbc","capture")
    curve([(145,166,5),(181,166,5),(207,126,5),(235,126,5)],"#ffc09d","capture")
    curve([(350,91,8),(380,91,8),(402,109,8),(447,109,8)],"#bcacff","model")
    curve([(352,132,8),(382,132,8),(405,149,8),(450,149,8)],"#83e0ba","review")
    emit('<g class="scene-stage scene-capture">')
    plane(11,22,0,89,94,"#0c121d",extra='opacity=".4"')
    for z in (26,49,72):
        cylinder(51,68,z,39,19,'url(#blue)','url(#bluewall)','#9bd5ff')
    emit(f'<g transform="{face(51,68,72)}" fill="none" stroke="#d6f1ff" stroke-width="2.3"><ellipse rx="17" ry="7" cy="-8"/><path d="M-17 -8V9c0 4 8 7 17 7s17-3 17-7V-8M-17 1c0 4 8 7 17 7s17-3 17-7"/></g>')
    # Engrave the visible cylinder wall; a floor label would be occluded by
    # the raised Redis modules in the foreground.
    label_x, label_y = pt(51, 97, 37)
    emit(f'<text x="{label_x:.2f}" y="{label_y:.2f}" text-anchor="middle" class="model-store-name" fill="#e2f5ff">PostgreSQL</text>')
    for v,z in ((29,17),(29,24),(29,31)):
        box(112,v,z,65,54,5,'url(#doc)','#276451','#1d6957','#99dfc6')
    emit(f'<g transform="{face(112,29,32)}" fill="none" stroke="#103e30" stroke-width="1.7" stroke-linecap="round"><path d="M14 12h17l7 7v22H14zM31 12v8h7M20 27h12M20 34h9"/><text x="55" y="45" text-anchor="end" class="model-micro" fill="#103e30" stroke="none">DOC</text></g>')
    emit(f'<g transform="{face(111,87,1)}"><rect width="69" height="17" rx="3" fill="#204d42" stroke="#81d5b8" stroke-width=".6"/><text x="34.5" y="11.7" text-anchor="middle" class="model-tiny" fill="#c1f4e0">MongoDB</text></g>')
    # Redis tile with two cache key units, stacked like compact memory shards.
    box(29,140,11,134,42,10,'#914b42','#643b39','#6e3d33','#d39680')
    for u in (40,80,120):
        box(u,149,24,31,24,7,'url(#cache)','#8c5248','#72463a','#ffcf9b')
        emit(f'<g transform="{face(u,149,24)}"><rect x="7" y="7" width="16" height="9" rx="2" fill="none" stroke="#653729" stroke-width="1"/><circle cx="11" cy="11.5" r="1.5" fill="#653729"/></g>')
    emit(f'<g transform="{face(68,185,1)}"><text x="28" y="9" text-anchor="middle" class="model-tiny" fill="#ffc8a7">Redis</text></g>')
    emit('</g><g class="scene-stage scene-model">')
    # Standing translucent architecture blueprint with matching projection,
    # support rail, a rear pane and a readable front pane.
    box(211,53,11,168,105,9,'#4e456e','#343049','#2d2a3d','#a393db')
    upright(219,75,149,145,124,5,'#8576c4','#39385d','#474066','#9890cf')
    upright(229,93,153,145,129,5,'#a49ae8','url(#glass)','#5f4d95','#c1b3fa')
    emit(f'<g transform="{front(229,98,153)}">')
    emit('''<rect x="5" y="5" width="135" height="119" rx="4" fill="none" stroke="#bca8ff" stroke-opacity=".5"/>
      <path d="M106 7h12L76 124H64Z" fill="#dfd4ff" opacity=".07"/>
      <text x="12" y="18" class="model-micro" fill="#d8ccff">CANONICAL</text>
      <text x="12" y="34" class="model-big" fill="#f2edff">SchemaModel</text>
      <path d="M21 56v42m0-26h11m-11 25h11" fill="none" stroke="#cbbaff" stroke-width="1.45"/>
      <circle cx="21" cy="56" r="2.8" fill="#8be4ff"/>
      <circle cx="21" cy="72" r="2.8" fill="#b9a3ff"/>
      <circle cx="21" cy="97" r="2.8" fill="#85e6c4"/>
      <g transform="translate(32 47)"><rect width="100" height="17" rx="3" fill="#2b345b" stroke="#7bbbe5" stroke-width=".7"/><text x="8" y="11.7" class="model-code" fill="#c9edff">auth.users</text></g>
      <g transform="translate(32 70)"><rect width="100" height="17" rx="3" fill="#413460" stroke="#c6b0fc" stroke-width=".7"/><text x="8" y="11.7" class="model-code" fill="#f2e9ff">sales.orders</text></g>
      <g transform="translate(32 93)"><rect width="100" height="17" rx="3" fill="#28574f" stroke="#8edcbf" stroke-width=".7"/><text x="8" y="11.7" class="model-code" fill="#d9ffec">catalog.products</text></g>
      <text x="12" y="119" class="model-micro" fill="#d3c6fb">CONSTRAINTS + LINKS</text>''')
    emit('</g>')
    for u in (223,360):
        box(u,119,14,10,30,5,'#9678cb','#554675','#494164','#c3aff5')
    emit('</g><g class="scene-stage scene-review">')
    # Evidence sheet on angled upright stand. Its green face is legible; amber
    # marks a question to investigate, not a severity or real finding claim.
    box(402,68,13,144,100,8,'#477d68','#284c46','#284e3e','#9bdcc5')
    upright(408,83,127,126,103,5,'#cee6bf','#6aa28d','#5d987e','#a3dcc5')
    upright(418,101,133,126,105,5,'#e1f8da','url(#receipt)','#73b59b','#f2fff0')
    emit(f'<g transform="{front(418,106,133)}">')
    emit('''<rect x="5" y="5" width="116" height="95" rx="4" fill="none" stroke="#6bad91" stroke-width=".7"/>
      <path d="M96 6h12l-32 93H64Z" fill="#fff" opacity=".24"/>
      <text x="12" y="18" class="model-micro" fill="#316554">REVIEW PACK</text>
      <text x="12" y="35" class="model-big" fill="#193e36">Evidence</text>
      <path d="M12 42h102" stroke="#6eb69d" stroke-width=".9"/>
      <g transform="translate(12 49)"><circle cx="5.5" cy="5.5" r="5.3" fill="#367f67"/><path d="m3 5.4 1.8 1.8 3.4-3.4" fill="none" stroke="#f6fff9" stroke-width="1.2" stroke-linecap="round"/><text x="15" y="9" class="model-code" fill="#204e40">Schema evidence</text></g>
      <g transform="translate(12 68)"><path d="M0 1h10l-5 9z" fill="#a76c22"/><text x="15" y="9" class="model-code" fill="#204e40">Review migration</text></g>
      <rect x="12" y="85" width="102" height="9" rx="2.6" fill="#9bd2ba"/>
      <text x="63" y="91.7" text-anchor="middle" class="model-micro" fill="#275848">NO AUTO-APPLY</text>''')
    emit('</g>')
    for u in (411,533): box(u,126,18,8,25,5,'#b0e3c0','#558a74','#427e68','#d2f2d8')
    emit('</g>')
    # Stage numbers and readable, unskewed enough labels on the front ridge.
    for u,word,col,number in [(23,'SOURCES','#9dd9fc','01'),(216,'MODEL','#c7b8ff','02'),(405,'REVIEW','#a7eacb','03')]:
        emit(f'<g transform="{face(u,192,1)}"><text x="0" y="12" class="model-num" fill="{col}">{number}</text><text x="22" y="12" class="model-stage-label" fill="{col}">{word}</text></g>')
    emit('</g></svg>')
    return '\n'.join(O)

if __name__ == "__main__":
    result=model()
    if "--inline" in sys.argv:
        page=Path(__file__).resolve().parents[2]/"website"/"index.html"
        a,b="<!-- MODEL START -->","<!-- MODEL END -->"
        original=page.read_text(encoding="utf-8")
        assert original.count(a)==original.count(b)==1
        head,rest=original.split(a)
        _,tail=rest.split(b)
        page.write_text(head+a+"\n"+result+"\n"+b+tail,encoding="utf-8")
    else:
        print(result)
