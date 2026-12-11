// Tiny static server for the example (in the app: `vite preview` or `netlify dev`).
import http from 'node:http';
import { readFile } from 'node:fs/promises';
http.createServer(async (req, res) => {
  try { res.writeHead(200, { 'content-type': 'text/html' }).end(await readFile(new URL('./site' + req.url.split('?')[0], import.meta.url))); }
  catch { res.writeHead(404).end(); }
}).listen(4183);
