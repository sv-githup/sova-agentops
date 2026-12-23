# pot + terms -> ar.po    python make_po.py in.pot terms.json out.po
import json, re, sys
pot, terms = open(sys.argv[1], encoding="utf-8").read(), json.load(open(sys.argv[2], encoding="utf-8"))
out, miss = ['msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=UTF-8\\n"\n"Language: ar\\n"\n'], []
for block in pot.split("\n\n")[1:]:
    m = re.search(r'^msgid ((?:"[^\n]*"\n?)+)', block, re.M)
    if not m: continue
    msg = "".join(json.loads(x) for x in m.group(1).strip().split("\n"))
    span = re.fullmatch(r'(<span[^>]*>)(.*)(</span>)', msg, re.S)
    ar = terms.get(msg) or (span and span[2] in terms and span[1] + terms[span[2]] + span[3])
    if ar: out.append(block[:m.start()] + m.group(0).rstrip() + "\nmsgstr " + json.dumps(ar, ensure_ascii=False))
    else: miss.append(msg)
open(sys.argv[3], "w", encoding="utf-8").write("\n\n".join(out) + "\n"); print(len(out) - 1, "translated; left:", miss)
