import http from 'node:http';
import { createHash } from 'node:crypto';

// Test-only, in-process S3 protocol emulator. No real cloud credentials/services.
export async function startS3Server() {
  const objects = new Map();
  let failing = false;
  const server = http.createServer(async (req, res) => {
    if (!req.headers.authorization?.startsWith('AWS4-HMAC-SHA256')) { res.writeHead(403).end(); return; }
    if (failing) { res.writeHead(503, { 'Content-Type': 'application/xml' }).end('<Error><Code>ServiceUnavailable</Code></Error>'); return; }
    const key = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'HEAD') { res.writeHead(200).end(); return; }
    if (req.method === 'PUT') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const data = Buffer.concat(chunks);
      objects.set(key, data);
      res.writeHead(200, { ETag: `"${createHash('md5').update(data).digest('hex')}"` }).end();
    } else if (req.method === 'GET') {
      const data = objects.get(key);
      if (!data) { res.writeHead(404, { 'Content-Type': 'application/xml' }).end('<Error><Code>NoSuchKey</Code></Error>'); return; }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': data.length }).end(data);
    } else if (req.method === 'DELETE') {
      objects.delete(key); res.writeHead(204).end();
    } else res.writeHead(405).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    objects,
    options: { bucket: 'validation-test', endpoint: `http://127.0.0.1:${server.address().port}`, region: 'us-east-2',
      credentials: { accessKeyId: 'test-access-key', secretAccessKey: 'test-secret-key' } },
    fail(value) { failing = value; },
    async close() { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); },
  };
}