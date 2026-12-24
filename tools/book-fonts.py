"""Cuts the types that EPUBs are set in (js/typeset.js): python3 tools/book-fonts.py <folder with the originals>

Folio Book is Libertinus Serif (github.com/alerque/libertinus), Folio Code is DejaVu Sans Mono: fewer characters, their
outlines as TrueType, of the features only the kerning. Needs fonttools.
"""
import gzip
import sys
from pathlib import Path

from fontTools import subset
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont, newTable

CHARS = [(0x20, 0x7E), (0xA0, 0x24F), (0x250, 0x2FF), (0x300, 0x36F), (0x370, 0x3FF), (0x400, 0x4FF), (0x1E00, 0x1FFF), (0x2000, 0x206F),
         (0x2070, 0x209F), (0x20A0, 0x20CF), (0x2100, 0x214F), (0x2150, 0x218F), (0x2190, 0x21FF), (0x2200, 0x22FF), (0x2300, 0x23FF),
         (0x2460, 0x24FF), (0x2500, 0x25FF), (0x2600, 0x26FF), (0x2700, 0x27BF)]
FONTS = {
    'LibertinusSerif-Regular.otf': ('Folio Book', 'Regular', 'folio-book'),
    'LibertinusSerif-Italic.otf': ('Folio Book', 'Italic', 'folio-book-italic'),
    'LibertinusSerif-Bold.otf': ('Folio Book', 'Bold', 'folio-book-bold'),
    'LibertinusSerif-BoldItalic.otf': ('Folio Book', 'Bold Italic', 'folio-book-bold-italic'),
    'DejaVuSansMono.ttf': ('Folio Code', 'Regular', 'folio-code'),
    'DejaVuSansMono-Bold.ttf': ('Folio Code', 'Bold', 'folio-code-bold'),
}


def to_truetype(font):
    glyphs = font.getGlyphSet()
    order = font.getGlyphOrder()
    out = {}
    for name in order:
        pen = TTGlyphPen(glyphs)
        glyphs[name].draw(Cu2QuPen(pen, font['head'].unitsPerEm / 1000, reverse_direction=True))
        out[name] = pen.glyph()
    font['loca'] = newTable('loca')
    font['glyf'] = glyf = newTable('glyf')
    glyf.glyphOrder = order
    glyf.glyphs = out
    font['maxp'] = maxp = newTable('maxp')
    maxp.tableVersion = 0x00010000
    for k in ('maxZones', 'maxTwilightPoints', 'maxStorage', 'maxFunctionDefs', 'maxInstructionDefs', 'maxStackElements', 'maxSizeOfInstructions'):
        setattr(maxp, k, 1 if k == 'maxZones' else 0)
    maxp.numGlyphs = len(order)
    for g in out.values():
        g.recalcBounds(glyf)
    font['post'].formatType = 3.0
    del font['CFF ']
    font.sfntVersion = '\0\1\0\0'


here = Path(__file__).resolve().parent.parent / 'fonts'
for file, (family, style, name) in FONTS.items():
    font = TTFont(Path(sys.argv[1]) / file)
    o = subset.Options()
    o.layout_features = ['kern']
    o.hinting = False
    o.name_IDs = [0, 1, 2, 4, 6, 13, 14]
    o.notdef_outline = True
    o.glyph_names = False
    o.drop_tables += ['FFTM', 'MATH', 'DSIG']
    s = subset.Subsetter(o)
    s.populate(unicodes=[c for a, b in CHARS for c in range(a, b + 1)])
    s.subset(font)
    if 'CFF ' in font:
        to_truetype(font)
    for r in font['name'].names:
        new = {1: family, 2: style, 4: f'{family} {style}', 6: f'{family}-{style}'.replace(' ', '')}.get(r.nameID)
        if new:
            r.string = new
    to = here / f'{name}.ttf'
    font.save(to)
    data = to.read_bytes()
    to.unlink()
    (here / f'{name}.ttf.gz').write_bytes(gzip.compress(data, 9, mtime=0))
    print(name, len(font.getGlyphOrder()), len(data), (here / f'{name}.ttf.gz').stat().st_size)
