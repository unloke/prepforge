import json,base64,re,os
src=open("/home/user/prepforge/web-src/board/ui.js").read(); berlin=src[src.index("berlin: {"):src.index("classic: {")]
PIECES=dict(re.findall(r"^    (\w): html`(.*?)`,$",berlin,re.M)); assert len(PIECES)==6
b64=lambda f:"data:audio/mpeg;base64,"+base64.b64encode(open("/home/user/prepforge/web-src/sounds/"+f,"rb").read()).decode()
page=open("page.html").read()
for k,v in dict(ENGINE=open("engine.js").read(),CORE=open("core.js").read().replace('/*WANTING*/[]',open('wanting.json').read()),PIECES=json.dumps(PIECES),SOUNDS=json.dumps([b64("move.mp3"),b64("capture.mp3")]),BOOK=json.dumps(open("book.txt").read()),ECO=json.dumps(open("eco.txt").read(),ensure_ascii=False),DECK=open("deck.js").read()).items():
    assert page.count("/*%s*/"%k)==1,k; page=page.replace("/*%s*/"%k,v)
out="/home/user/prepforge/scripts/guest-tour/cards"; os.makedirs(out,exist_ok=True)
open(out+"/index.html","w").write(page); print(len(page))
