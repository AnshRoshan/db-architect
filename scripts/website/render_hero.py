"""Original DB Architect landing illustration; Blender 4.3+ procedural mesh scene.

All shapes, meshes, labels and materials here are fictional and authored for the
project. No imported models, textures, real schemas, data, provider or network.
Usage:
  blender -b -t 6 -P render_hero.py -- --output /tmp/architecture.png --width 900
Optional --blend saves the editable scene to a local .blend file.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import math
import sys

import bpy
from mathutils import Vector

args = argparse.ArgumentParser()
args.add_argument("--output", type=Path, required=True)
args.add_argument("--width", type=int, default=900)
args.add_argument("--samples", type=int, default=48)
args.add_argument("--blend", type=Path)
cfg = args.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

def rgb(value):
    value = value.strip("#")
    srgb = [int(value[n:n+2], 16) / 255 for n in (0, 2, 4)]
    return tuple(x / 12.92 if x < 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in srgb)

def material(name, col, rough=.36, metal=.0, transmission=0, emission=0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    p = m.node_tree.nodes.get("Principled BSDF")
    color = (*rgb(col), 1.0)
    p.inputs["Base Color"].default_value = color
    p.inputs["Metallic"].default_value = metal
    p.inputs["Roughness"].default_value = rough
    p.inputs["Transmission Weight"].default_value = transmission
    p.inputs["IOR"].default_value = 1.46
    if emission:
        p.inputs["Emission Color"].default_value = color
        p.inputs["Emission Strength"].default_value = emission
    m.diffuse_color = color
    return m

graphite = material("Graphite ceramic", "262D3A", .36, .22)
graphite_dark = material("Graphite underside", "141C2A", .42, .15)
graphite_top = material("Fine slate", "313B4D", .32, .16)
graphite_line = material("Engraved graphite", "465568", .5, .13)
violet = material("Smoked iris glass", "6251B5", .24, .04, .30)
violet_edge = material("Anodized amethyst", "9A8BF1", .23, .48)
violet_emit = material("Lavender optical line", "A899FF", .28, .12, 0, 1.35)
violet_card = material("Blue-violet ceramic card", "34416D", .38, .1)
card_text = material("Ivory type", "E9EEFF", .5, 0, 0, .22)
card_line = material("Card rows", "A5BCE4", .35, .10, 0, .18)
cyan_body = material("Sapphire database shell", "237FBE", .22, .4)
cyan_top = material("Blue enamel", "6ACAF2", .27, .28)
cyan_line = material("Cyan edge highlight", "7EDDFE", .28, .2, 0, 1.1)
jade_body = material("Jade document", "469E8C", .28, .25)
jade_top = material("Frosted emerald", "ADEBD1", .24, .10, .10)
jade_line = material("Jade optical line", "91F4CF", .28, .12, 0, 1.15)
jade_dark = material("Deep jade ink", "184B43", .45, .08)
jade_face = material("Pale mint porcelain", "D6F3E4", .30, .07, .04)
amber_body = material("Warm amber polymer", "BF7545", .30, .25)
amber_top = material("Pale amber", "FFCF94", .27, .1)
amber_ink = material("Amber ink", "7D481B", .4, .04)
white = material("White ceramic", "EDF6F5", .32, .03, 0, .13)
mist = material("Soft silver type", "B9C7D8", .42, .06, 0, .15)

def bevel(obj, width=.06, segments=3):
    mod=obj.modifiers.new("Precision bevel","BEVEL"); mod.width=width; mod.segments=segments
    mod = obj.modifiers.new("Weighted normals","WEIGHTED_NORMAL"); mod.keep_sharp=True
    return obj

def cube(name, loc, dims, mat, radius=.06, rz=0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    obj=bpy.context.object; obj.name=name
    obj.dimensions=dims
    bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
    obj.rotation_euler.z=rz
    obj.data.materials.append(mat)
    if radius: bevel(obj,radius)
    return obj

def cylinder(name, loc, radius, depth, mat, vertices=64, bevel_width=.035):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=loc)
    obj=bpy.context.object; obj.name=name; obj.data.materials.append(mat)
    if bevel_width: bevel(obj,bevel_width,3)
    for p in obj.data.polygons:
        if len(p.vertices)==4: p.use_smooth=True
    return obj

def torus(name, loc, major, minor, mat, rotation=(0,0,0)):
    bpy.ops.mesh.primitive_torus_add(major_segments=64, minor_segments=12,
        location=loc, rotation=rotation, major_radius=major, minor_radius=minor)
    obj=bpy.context.object; obj.name=name; obj.data.materials.append(mat)
    for p in obj.data.polygons: p.use_smooth=True
    return obj

def trace(name, points, mat, radius=.026):
    curve=bpy.data.curves.new(name,'CURVE'); curve.dimensions="3D"
    curve.resolution_u=1; curve.bevel_depth=radius; curve.bevel_resolution=3
    spl=curve.splines.new("POLY"); spl.points.add(len(points)-1)
    for pt,co in zip(spl.points,points): pt.co=(*co,1)
    obj=bpy.data.objects.new(name,curve); bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat); return obj

def text(name, value, loc, size, mat, *, align="CENTER", front=True, extrude=.002):
    f=bpy.data.curves.new(name,"FONT"); f.body=value; f.size=size; f.align_x=align
    f.align_y="CENTER"; f.extrude=extrude; f.bevel_depth=.0008; f.materials.append(mat)
    o=bpy.data.objects.new(name,f); bpy.context.collection.objects.link(o); o.location=loc
    if front: o.rotation_euler=(math.pi/2,0,0)
    return o

def dot(name, loc, radius, mat):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=10, radius=radius, location=loc)
    o=bpy.context.object; o.name=name; o.data.materials.append(mat)
    for p in o.data.polygons:p.use_smooth=True
    return o

# A physically modelled three-zone deck. The raised middle stage and soft-lit
# edges keep the same visual grammar as the original approved illustration.
cube("Low graphite lower deck", (0,0,-.30),(11.88,4.44,.24),graphite_dark,.12)
cube("Rounded floating architecture platform",(0,0,-.08),(12.0,4.55,.32),graphite,.13)
cube("Inset slate surface",(0,0,.089),(11.72,4.26,.10),graphite_top,.10)
for x,n,label,accent in [(-3.87,"01","SOURCES",cyan_line),(0,"02","MODEL",violet_emit),(3.87,"03","REVIEW",jade_line)]:
    cube(label+" platform",(x,.17,.19),(3.52,3.55,.15),graphite_dark,.10)
    cube(label+" anodized rim",(x,-1.54,.20),(3.29,.044,.052),accent,.02)
    cube(label+" front label plate",(x,-2.23,-.075),(2.55,.055,.21),graphite_dark,.025)
    text(label+" deck caption",n+"  "+label,(x,-2.265,-.075),.175,accent)
# Physical trace lines on the top deck with short vertical feeds.
trace("Captured metadata from sources to model",
      [(-3.7,-1.22,.29),(-2.28,-1.22,.29),(-2.07,-.97,.29),(-1.64,-.97,.29),(-1.52,-.68,.29),(-1.16,-.68,.29),(-.94,-.39,.29),(-.94,.11,.58)],cyan_line,.025)
trace("Reviewed model to evidence pack",
      [(1.13,-.36,.30),(1.43,-.73,.30),(1.70,-.73,.30),(1.93,-1.14,.30),(2.41,-1.14,.30),(2.72,-.73,.30),(3.88,-.73,.32),(3.88,.16,.64)],jade_line,.026)
for i,(x,y,col) in enumerate([(-2.07,-.97,cyan_line),(-1.64,-.97,cyan_line),(1.70,-.73,violet_emit),(2.41,-1.14,jade_line)]):
    dot("Capture or review trace bead "+str(i),(x,y,.315),.057,col)

# Source objects: stacked relational disk, layered document sheets, key/cache cubes.
sx,sy=-4.83,.23
cylinder("SQL steel foot",(sx,sy,.34),.90,.16,graphite_top,bevel_width=.05)
for i,z in enumerate([.64,1.11,1.58]):
    cylinder("SQL database stack tier "+str(i),(sx,sy,z),.78,.43,cyan_body,bevel_width=.065)
    cylinder("SQL cobalt tier top "+str(i),(sx,sy,z+.205),.75,.055,cyan_top,bevel_width=.02)
    torus("SQL metallic seam "+str(i),(sx,sy,z-.18),.747,.025,cyan_line)
    # An actual inset status strip, not a provider logo.
    cube("Database status "+str(i),(sx+.22,sy-.742,z-.02),(.29,.038,.062),cyan_line,.014)
cylinder("SQL top circular cap",(sx,sy,1.845),.74,.11,cyan_top,bevel_width=.035)
torus("SQL top cap ring",(sx,sy,1.912),.49,.032,cyan_line)
cylinder("SQL inner disk",(sx,sy,1.903),.37,.038,cyan_body,bevel_width=.016)
text("SQL source label","SQL",(sx,sy-.795,.57),.22,white)
# Documents behind the compact cache, with actual line work on the top tile.
for i, z in enumerate([.39,.61,.83,1.05]):
    cube("Document tile "+str(i),(-3.25,.87,z),(1.55,1.46,.15),jade_top if i==3 else jade_body,.055,(-.10+i*.065))
for i in range(4):
    cube("Document top engraved row "+str(i),(-3.30,.61+i*.16,1.135),(.83 if i else .56,.048,.015),jade_dark,.008,.095)
cube("Document corner mark",(-3.01,1.31,1.135),(.21,.18,.02),jade_line,.015,.095)
text("Document source label","DOCS",(-3.21,.07,.92),.17,jade_dark)
# Cache blocks on the near side.
for i,(x,y,z) in enumerate([(-3.28,-.72,.49),(-2.72,-.72,.49),(-3.0,-.72,1.01)]):
    cube("Key/cache block "+str(i),(x,y,z),(.49,.56,.49),amber_body,.055)
    cube("Cache face inset "+str(i),(x,y-.285,z),(.35,.035,.34),amber_top,.04)
    cube("Cache tiny slot "+str(i),(x,y-.307,z),(.17,.012,.045),amber_ink,.008)
text("Cache source label","CACHE",(-3.0,-1.10,.32),.15,amber_top,front=False)

# A raised upright translucent canonical model with depth and tangible supports.
cx,cy=0,.36
for x in [-1.20,1.20]:
    cube("Model board foot",(x,cy,.36),(.34,.86,.14),violet_edge,.06)
    cube("Model stand support",(x,cy,.68),(.19,.19,.63),violet_edge,.035)
cube("Translucent canonical glass slab",(cx,cy,1.84),(3.21,.255,2.64),violet,.115)
front=cy-.153
for x in [-1.55,1.55]:
    cube("Canonical panel side rim",(x,front,1.84),(.074,.18,2.52),violet_edge,.036)
for z in [.57,3.11]:
    cube("Canonical panel horizontal rim",(0,front,z),(3.18,.18,.075),violet_edge,.036)
text("Canonical title","CANONICAL MODEL",(0,front-.103,2.87),.20,white)
# Raised card meshes, row bars and a connected diagram embedded in the slab.
for name,x,z,tone in [("users",-.72,2.24,violet_card),("orders",.72,2.24,violet_card),("products",-.72,1.30,violet_card),("items",.72,1.30,violet_card)]:
    cube("Schema entity "+name,(x,front-.066,z),(1.21,.14,.72),tone,.067)
    cube("Schema accent strip "+name,(x,front-.145,z+.287),(1.04,.028,.037),cyan_line if name in ["orders","items"] else jade_line if name=="products" else violet_emit,.012)
    text("Entity name "+name,name,(x,front-.158,z+.117),.169,card_text)
    for j,L in enumerate([.76,.62]):
        cube("Entity field bar "+name+str(j),(x-.065,front-.158,z-.08-j*.128),(L,.024,.025),card_line,.010)
    dot("Field key "+name,(x+.414,front-.18,z-.078),.035,amber_top)
trace("Declared orders users",[(.115,front-.08,2.24),(-.115,front-.08,2.24)],cyan_line,.042)
trace("Declared items orders",[(.72,front-.08,1.66),(.72,front-.08,1.88)],cyan_line,.036)
trace("Declared items products",[(.115,front-.08,1.30),(-.115,front-.08,1.30)],jade_line,.036)
text("Model metadata label","CAPTURED SCHEMA",(0,front-.097,.73),.148,card_text)
# Review-only evidence slab, visually lighter than the central model.
rx,ry=3.93,.44
for x in [rx-.96,rx+.96]:
    cube("Review slab foot",(x,ry,.37),(.35,.86,.15),jade_body,.06)
    cube("Review stand",(x,ry,.65),(.19,.18,.55),jade_body,.035)
cube("Evidence frame",(rx,ry,1.71),(2.94,.28,2.60),jade_body,.12)
pface=ry-.16
cube("Pale mint evidence sheet",(rx,pface,1.71),(2.76,.13,2.42),jade_face,.09)
text("Evidence pack label","REVIEW PACK",(rx,pface-.078,2.69),.17,jade_dark)
text("Evidence title","Evidence",(rx,pface-.079,2.36),.37,jade_dark)
cube("Evidence divider",(rx,pface-.08,2.07),(2.27,.024,.035),jade_body,.014)
# Checkmark and outline triangle, both actual extruded curve shapes.
ckx=rx-1.0
torus("Captured schema check ring",(ckx,pface-.11,1.78),.135,.024,jade_body,(math.pi/2,0,0))
trace("Check glyph",[(ckx-.071,pface-.137,1.778),(ckx-.011,pface-.137,1.713),(ckx+.104,pface-.137,1.850)],jade_dark,.025)
text("Captured schema evidence","Captured schema",(rx-.73,pface-.084,1.78),.183,jade_dark,align="LEFT")
trace("Warning glyph",[(ckx,pface-.137,1.48),(ckx-.14,pface-.137,1.24),(ckx+.14,pface-.137,1.24),(ckx,pface-.137,1.48)],amber_ink,.023)
trace("Warning glyph bar",[(ckx,pface-.14,1.40),(ckx,pface-.14,1.32)],amber_ink,.018)
dot("Warning glyph point",(ckx,pface-.14,1.282),.014,amber_ink)
text("Review only evidence","Review only",(rx-.73,pface-.084,1.36),.183,jade_dark,align="LEFT")
cube("Review only badge",(rx,pface-.085,.85),(2.14,.06,.35),jade_dark,.07)
text("No auto apply","NO AUTO-APPLY",(rx,pface-.121,.85),.175,jade_top)

def point_at(obj, target):
    obj.rotation_euler=(Vector(target)-obj.location).to_track_quat("-Z","Y").to_euler()

def area(name,loc,target,power,size,color):
    data=bpy.data.lights.new(name,"AREA"); data.energy=power; data.shape="DISK"; data.size=size; data.color=rgb(color)
    obj=bpy.data.objects.new(name,data); bpy.context.collection.objects.link(obj); obj.location=loc; point_at(obj,target)
    return obj

area("Large softbox key",(-5.2,-7.4,8.8),(0,0,1.2),2100,6.0,"F6F3FF")
area("Cool rear strip",(-1.0,5.5,5.6),(0,0,1.4),1750,4.1,"9E98FF")
area("Jade rim",(6.2,1.8,6.2),(3,0,1.4),1050,3.4,"C1F9EC")
area("Front fill",(6.8,-7.5,4.2),(1.5,0,1.2),850,5.4,"DDE8FF")
scene.world=bpy.data.worlds.new("Graphite studio")
scene.world.use_nodes=True
bg=scene.world.node_tree.nodes.get("Background"); bg.inputs["Color"].default_value=(*rgb("A3B7D1"),1); bg.inputs["Strength"].default_value=.34

cam=bpy.data.cameras.new("Wide product camera"); camera=bpy.data.objects.new("Wide product camera",cam)
bpy.context.collection.objects.link(camera); camera.location=(-6.8,-14.8,9.1)
point_at(camera,(0,.02,1.13)); scene.camera=camera
cam.type="ORTHO"; cam.ortho_scale=13.20

scene.render.engine="CYCLES"; scene.cycles.device="CPU"
scene.cycles.samples=cfg.samples
# CPU Cycles rendering is reproducible on builds without optional OIDN.
scene.cycles.use_denoising=False
scene.cycles.max_bounces=8; scene.cycles.transmission_bounces=5
scene.render.film_transparent=True
scene.render.resolution_x=cfg.width; scene.render.resolution_y=round(cfg.width*.59); scene.render.resolution_percentage=100
scene.render.image_settings.file_format="PNG"; scene.render.image_settings.color_mode="RGBA"; scene.render.image_settings.color_depth="8"
scene.view_settings.view_transform="AgX"
try: scene.view_settings.look="AgX - Medium High Contrast"
except TypeError: pass
scene.render.filepath=str(cfg.output.resolve())
cfg.output.parent.mkdir(parents=True,exist_ok=True)
if cfg.blend:
    cfg.blend.parent.mkdir(parents=True,exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(cfg.blend.resolve()))
bpy.ops.render.render(write_still=True)
