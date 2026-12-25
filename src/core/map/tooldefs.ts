// Royal's map tools as an agent is shown them (MCP tools/list). Plain data
// with no import: Royal's MCP server (iris/ask.ts) is a small program of its
// own and lists them as they are. The answers are worded in agent.ts.
// Rows map_find shows of item names, and of each other place it looks in.
export const MAP_FIND_LIMIT = { default: 20, max: 50 };
export const MAP_FIND_REST = { default: 3, max: 20 };
export const MAP_ITEM_LIMIT = { default: 30, max: 100 };

export const MAP_TOOLS = [
  {
    name: 'map_find',
    description:
      "Royal's map of the repos and what they lean on: finds where a word is, on the map and in the repos' files. On the map it looks in four places, in this order: the names of items (repos, the objects their files define such as Kubernetes objects and Terraform blocks, and cloud resources); the names the map's lines point to, tied to an item or not (hosts, images, workflows, packages); the paths of the repos' files; and the evidence lines whose end the map wrote under another name. Each row says where it was found, and a line comes with its evidence and when it was checked. A list too long to show whole ends with every repo it is in and how many are there, so an answer about which repos is whole. A file found by its path is not an item: what leans on it is not known unless it defines items. Then it searches the text of the files in every repo Royal holds and names the repos no list above has, by file and line number only: the map has no relation for those, so read the file to see what the word does there. When it says all were searched, the list of repos is whole for that word as written; a thing under another name is not in it. Files Royal leaves unread (they may hold values) are not searched. Read an item with map_item. The answer starts with when the map was made and whether every repo is read at the version Royal holds now: while one is not, an empty answer does not mean the thing is not there.",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Part of a name, a path or a line: a service, repo, object, resource, host, image, workflow or file name. At least two characters.' },
        limit: { type: 'number', description: `At most this many rows of each place (default ${MAP_FIND_LIMIT.default} item names and ${MAP_FIND_REST.default} of each other, up to ${MAP_FIND_LIMIT.max} and ${MAP_FIND_REST.max}).` },
      },
      required: ['query'],
    },
  },
  {
    name: 'map_item',
    description:
      "One item of Royal's map: what it leans on and what leans on it. Each line gives the other end, where the map got the line, its evidence (repo, file, line number and the line itself) and when it was checked. Ask it for what reaches a thing from outside the files you have, and before you change a thing; then confirm in the files what your work depends on, above all a line with a mark. Where a line came from: file (the map's reading agent quoted that line), doc (a document such as a README says so; not checked against the code), ai (a worker read the code around a name and decided it points there), shape (decided once for config lines of the same shape and applied to the rest; the weakest: in one sample, 17% of a shape's lines were decided otherwise when asked one by one), path (a route sends the path written on the line to that service, and a worker decided the line sends to it), host (the line writes an address: with a path a route sends to a service, that service, else the gateway or route that takes the host; a worker decided the line leans on the address, and its relation says how: 부름 a call, 허용 목록 a list of allowed or compared addresses, 자기 주소 its own address, 링크 a link for people, 설정 a setting of the address), program (a deploy document names the repo or its image). Marks: 'test or helper script' and 'comment or text' (may be no real dependency), 'repo changed since' (read from an older version of the repo than Royal holds now: check the file). 'Lines that only name it' write this item's name (or a path a route sends to it) and were tied to no item, because other items have the same name (one per environment, say): the map did not choose which, so check where the line runs. Lines 'through shared packages' are in package files a repo imports, not in the repo itself.",
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: "The item's number, as map_find gives it." },
        limit: { type: 'number', description: `Lines shown in each part (default ${MAP_ITEM_LIMIT.default}, up to ${MAP_ITEM_LIMIT.max}).` },
      },
      required: ['id'],
    },
  },
];
