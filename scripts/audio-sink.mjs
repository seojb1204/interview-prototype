// Separate, loopback-only sink for the optional multipart memory benchmark.
import { createServer } from 'node:http';
if (!process.send) throw Error('Run scripts/audio-benchmark.mjs --loopback');
const server = createServer(async (req,res) => {
  if (req.method !== 'POST' || req.url !== '/synthetic') return res.writeHead(404).end();
  let bytes = 0;
  for await (const part of req) bytes += part.length;
  const ok = bytes > 0 && bytes === Number(req.headers['content-length']) &&
    req.headers['content-type']?.startsWith('multipart/form-data; boundary=');
  res.writeHead(ok ? 200 : 400,{'Content-Type':'application/json','Connection':'close'});
  res.end(JSON.stringify({text:'합성 테스트입니다.'}));
});
server.listen(0,'127.0.0.1',() => process.send(server.address().port));
process.once('disconnect',() => server.close());
