import json,time,urllib.request
prompts=json.load(open('/home/sameer/Music/NIGHT_SHIFT/runs/local-bench/prompts.json'))
out_path='/home/sameer/Music/NIGHT_SHIFT/runs/local-bench/results.log'
def log(s):
    open(out_path,'a').write(s+'\n'); print(s, flush=True)
def call(model, system, prompt, maxtok):
    data=json.dumps({"model":model,"messages":[{"role":"system","content":system},{"role":"user","content":prompt}],"max_tokens":maxtok,"temperature":0.1,"stream":False}).encode()
    req=urllib.request.Request("http://127.0.0.1:11434/v1/chat/completions", data=data, headers={"Content-Type":"application/json"})
    t=time.time()
    try:
        with urllib.request.urlopen(req, timeout=420) as r:
            out=json.loads(r.read())
        msg=out["choices"][0]["message"]["content"]
        log(f"=== {model} chars={len(prompt)} wall={time.time()-t:.1f}s usage={out.get('usage')} out_chars={len(msg)}\n{msg[:900]}")
    except Exception as e:
        log(f"=== {model} chars={len(prompt)} ERROR wall={time.time()-t:.1f}s: {e}")
TRIAGE_SYS="You are the Triage agent of NIGHT_SHIFT. Write a short prioritized work order in plain text, maximum 180 words. Never invent findings. If backlog is clear, say so and suggest monitoring."
REP_SYS="You are the Reporter agent of NIGHT_SHIFT. Write an accurate Markdown morning report from the supplied facts. Never claim a check passed unless the data says so."
log(f"start {time.strftime('%FT%TZ', time.gmtime())} free?")
call("qwen2.5:0.5b", TRIAGE_SYS, prompts["triage"], 180)
call("qwen2.5:0.5b", REP_SYS, prompts["reporter"], 320)
log(f"done {time.strftime('%FT%TZ', time.gmtime())}")
