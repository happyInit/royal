// A git server on this computer for the checks (clean-check.mjs), seen at any
// address: git goes to http://<any name>/x.git through it (http_proxy), and
// git's own http-backend answers from a folder of bare repositories. So a copy
// has a remote that is somewhere else, and nothing goes over the network.
//   node tools/fake-remote.mjs <folder>     prints its address
// Some names answer in another way: shut (no such repository there), dead (the
// line goes dead), login (it wants one), old (a server that gives only what it
// lists), mixed (it wants a login for /private..), half (the same, and takes
// none). Each question is a line in
// <folder>/asked. What stands in <folder>/late.json (a command) is
// run once, at the next question: something that happens while the copies are
// looked at.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const dir = process.argv[2];
const late = join(dir, 'late.json');
const server = createServer((req, res) => {
  // A proxy is asked with the whole address.
  const url = new URL(req.url, 'http://itself');
  const who = url.hostname.split('.')[0];
  appendFileSync(join(dir, 'asked'), `${JSON.stringify({ host: url.hostname, path: url.pathname, login: req.headers.authorization ?? null })}\n`);
  if (existsSync(late)) {
    const [command, ...args] = JSON.parse(readFileSync(late, 'utf8'));
    rmSync(late);
    spawnSync(command, args, { stdio: 'inherit' });
  }
  if (who === 'dead') return void req.socket.destroy();
  if (who === 'shut') return void res.writeHead(404).end();
  if (who === 'login' || (url.pathname.startsWith('/private') && (who === 'half' || (who === 'mixed' && !req.headers.authorization)))) return void res.writeHead(401, { 'www-authenticate': 'Basic realm="x"' }).end();
  const cgi = spawn('git', ['http-backend'], {
    env: {
      ...process.env, GIT_PROJECT_ROOT: dir, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: decodeURIComponent(url.pathname), QUERY_STRING: url.search.slice(1), REQUEST_METHOD: req.method, REMOTE_ADDR: '127.0.0.1',
      CONTENT_TYPE: req.headers['content-type'] ?? '', HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '', GIT_PROTOCOL: who === 'old' ? '' : (req.headers['git-protocol'] ?? ''),
    },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  cgi.stdin.on('error', () => undefined);
  req.pipe(cgi.stdin);
  // Its answer: lines of a header, an empty one, and the rest as it is.
  let head = Buffer.alloc(0);
  let open = false;
  cgi.stdout.on('data', (d) => {
    if (open) return void res.write(d);
    head = Buffer.concat([head, d]);
    const end = head.indexOf('\r\n\r\n');
    if (end < 0) return;
    const { Status = '200', ...said } = Object.fromEntries(head.subarray(0, end).toString().split('\r\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
    res.writeHead(parseInt(Status, 10), said);
    open = true;
    res.write(head.subarray(end + 4));
  });
  cgi.on('close', () => res.end());
});
// An https address is not answered: the line is closed.
server.on('connect', (_req, socket) => socket.destroy());
server.listen(0, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}`));
