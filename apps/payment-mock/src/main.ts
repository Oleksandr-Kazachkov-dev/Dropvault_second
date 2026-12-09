import { createServer } from 'node:http';

const port = Number(process.env.PORT ?? 4300);

const server = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/health') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  response.writeHead(404, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }));
});

// Bound to all interfaces inside the container; compose publishes the port on 127.0.0.1 only.
server.listen(port, '0.0.0.0');
