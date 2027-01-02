import http from "node:http"
import { createRequire } from "node:module"
const { WebSocketServer } = createRequire(new URL("../../../../apps/server-conformance/package.json", import.meta.url))("ws")
const page = (n) => `<meta charset=utf-8><title>Live ${n}</title><body style="font:20px sans-serif;margin:40px"><h2>On the workshop's localhost</h2><p>Visit ${n}<p>WebSocket: <span id=w>…</span><p>Download: <span id=d>…</span><script>
const t0=performance.now(),s=new WebSocket("ws://"+location.host+"/echo");let n=0,at=0,sum=0,worst=0,open=0,during="";
const ms=(x)=>Math.round(x)+" ms",line=()=>"open after "+ms(open)+", "+n+" answers, average "+ms(sum/n)+", worst "+ms(worst);
s.onopen=()=>{open=performance.now()-t0;at=performance.now();s.send("1")};s.onmessage=(e)=>{const d=performance.now()-at;n++;sum+=d;worst=Math.max(worst,d);w.textContent=line()+during;setTimeout(()=>{at=performance.now();s.send(String(n+1))},20)};s.onclose=()=>w.textContent+=", closed"
;const k=new Worker("/worker.js"),t=performance.now();k.onmessage=(e)=>{if(e.data<0){worst=Math.max(worst,performance.now()-at);during=" | while it ran: "+line();fetch("/told?"+encodeURIComponent(line()+" | "+((performance.now()-t)/1000).toFixed(1)+" s"));d.textContent="done in "+((performance.now()-t)/1000).toFixed(1)+" s"}else d.textContent=e.data+" MB"}
</script>`
const server = http.createServer((q, r) => {
  if (q.url === "/big") { let left = 100; r.writeHead(200, { "content-length": left << 20 }); const piece = Buffer.alloc(1 << 20, 7), more = () => { while (left > 0) { left--; if (!r.write(piece)) { r.once("drain", more); return } } r.end() }; more(); return }
  if (q.url === "/worker.js") { r.setHeader("content-type", "text/javascript"); r.end(`(async()=>{const r=await fetch("/big"),b=r.body.getReader();let got=0,last=0;for(;;){const {done,value}=await b.read();if(done)break;got+=value.length;if(performance.now()-last>200){last=performance.now();postMessage(got>>20)}}postMessage(-1)})()`); return }
  if (q.url.startsWith("/told?")) { console.log("TOLD", decodeURIComponent(q.url.slice(6))); r.end(); return }
  const n = Number(/visits=(\d+)/.exec(q.headers.cookie ?? "")?.[1] ?? 0) + 1
  console.log(q.method, q.url, "visit", n); r.writeHead(200, { "content-type": "text/html", "set-cookie": `visits=${n}; max-age=99999` }); r.end(page(n))
})
new WebSocketServer({ server }).on("connection", (s) => { console.log("socket"); s.on("message", (m) => s.send(String(m))) })
server.listen(45874, "127.0.0.1"); setTimeout(() => process.exit(), 7200000)
