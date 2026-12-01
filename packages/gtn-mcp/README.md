# @galaxyproject/gtn-mcp

An MCP server for the [Galaxy Training Network](https://training.galaxyproject.org): find a
tutorial anywhere in GTN, and find the workflows those tutorials ship.

## Why it indexes

The GTN API has no search endpoint. There is `topics.json`, a payload per topic, and nothing that
spans them. Searching across GTN therefore means reading all ~35 topics — about 26MB — which is
far too much to pull for one query. So this server pulls once, projects every material down to
the fields a search actually reads, and keeps the result: roughly 1MB covering 629 tutorials and
413 workflows.

The first search builds that index (a few seconds). Later searches are local and instant. The
index is refreshed when it is a day old. If GTN is unreachable and a stale index exists, the
stale one is served rather than failing — yesterday's tutorials beat an error.

## Tools

### `gtn_find_tutorial`

Ranked search over every GTN tutorial. Takes `query` in plain words, plus optional `topic`,
`tool` (a Galaxy tool id or fragment), `server` (a Galaxy server URL), `has_workflow` and `limit`.

Every query word must match somewhere, which keeps results tight. When nothing matches all of
them the search relaxes rather than returning empty, and says so with `relaxed: true`.

GTN marks unfinished material with `draft: true`. Drafts are ranked well below finished
tutorials but not hidden — for some queries the only GTN material that exists is a draft — and
every result that is one says so, as does `top_hit_is_draft` when the best match is unfinished.

### `gtn_find_workflow`

The same search, returning the workflows attached to the matching tutorials. Each result carries
`ga_url` (the workflow file, importable into Galaxy), `trs_endpoint` (the same descriptor over
GA4GH TRS) and `tested`, which marks the workflows GTN covers in CI. `tests_only` filters to
those.

These are _teaching_ workflows — each comes with the tutorial that explains it. For production
workflows, search the [IWC](https://iwc.galaxyproject.org) registry instead.

## Running it

```jsonc
{
  "mcpServers": {
    "gtn": { "command": "npx", "args": ["-y", "@galaxyproject/gtn-mcp"] },
  },
}
```

Until the first release reaches npm, point it at a checkout instead:

```jsonc
{
  "mcpServers": {
    "gtn": { "command": "node", "args": ["/path/to/orbit/packages/gtn-mcp/bin/gtn-mcp.js"] },
  },
}
```

`GTN_MCP_CACHE_DIR` overrides where the index is cached; the default is the usual per-user cache
directory. `gtn-mcp --build-index` builds it up front instead of on first search — useful from a
postinstall step or a cron entry. It exits 0 on a complete index, 2 if some GTN topics could not
be read, and 1 if the build failed outright.

If a topic cannot be read, the index is still built and searched, but every result carries an
`index_partial` field naming the missing topics, and a partial build is not written over a
complete cached one.

## Notes

The server speaks MCP over stdio directly rather than through the SDK: it answers four methods
and holds no session state, so a dependency would cost more than it saves.

Orbit itself does **not** run this server. It calls the same search in-process (see
`extensions/orbit/tools.ts`), because Orbit's browser and web shells cannot spawn a subprocess
and the in-process path works in all three. Both sit on one implementation in `shared/gtn-index.js`.

`lib/vendor/` holds the copy of that shared code this package publishes with, so the tarball is
self-contained and has no runtime dependencies. It is generated — run `npm run sync:gtn-mcp-vendor`
from the repo root after changing anything under `shared/`, and commit the result. CI fails on
drift via `npm run check:gtn-mcp-vendor`, and `npm pack` re-checks it. Never edit `lib/vendor/`
by hand.
