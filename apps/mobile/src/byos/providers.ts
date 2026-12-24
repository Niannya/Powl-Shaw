import type { StoragePartition } from "../storage/repository";
import { personal, component, sha256 } from "./journal";
import { CHUNK, CloudConflict, type Bytes, type CloudTransport, type UploadSession } from "./types";

type Token = () => Promise<string>;
type Entry = { name: string; id: string; folder: boolean; etag?: string };
function check(response: Response) {
  if ([409, 412].includes(response.status)) throw new CloudConflict("Cloud file changed");
  if (!response.ok) throw Error("Cloud request failed " + response.status);
  return response;
}
function parts(path: string) {
  const names = path.split("/");
  if (names[0] !== "vault" || names.some((name) => !/^[\w-][\w.-]*$/.test(name)))
    throw Error("Unsafe vault path");
  return names;
}
function range(start?: number, end?: number): Record<string, string> {
  return start === undefined
    ? {}
    : { Range: "bytes=" + start + "-" + (end === undefined ? "" : end - 1) };
}
function chunk(start: number, data: Bytes, size: number): RequestInit {
  return {
    method: "PUT",
    body: data,
    headers: { "Content-Range": "bytes " + start + "-" + (start + data.length - 1) + "/" + size },
  };
}
function guardWrite(path: string, match?: string) {
  if (
    match !== undefined &&
    (!/^vault\/writers\/[\w-]+\/\d+\/head\.json$/.test(path) || !match || match === "*")
  )
    throw new CloudConflict("Immutable path");
}
abstract class Drive {
  constructor(
    private readonly token: Token,
    protected readonly http: typeof fetch,
  ) {}
  protected async request(url: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer " + (await this.token()));
    return this.http(url, { ...init, headers });
  }
  protected abstract root(): Promise<string>;
  protected abstract children(parent: string, name?: string): Promise<Entry[]>;
  protected abstract mkdir(parent: string, name: string): Promise<string>;
  protected async lookup(parent: string, name: string) {
    const found = (await this.children(parent, name)).filter((file) => file.name === name);
    if (found.length > 1) throw new CloudConflict("Ambiguous vault path");
    return found[0];
  }
  protected async folder(names: string[], create: boolean) {
    let parent = await this.root();
    for (const name of names) {
      let entry = await this.lookup(parent, name);
      if (!entry) {
        if (!create) return null;
        try {
          parent = await this.mkdir(parent, name);
          continue;
        } catch (e) {
          if (!(e instanceof CloudConflict)) throw e;
          entry = await this.lookup(parent, name);
        }
      }
      if (!entry?.folder) throw new CloudConflict("Expected folder");
      parent = entry.id;
    }
    return parent;
  }
  protected async target(path: string) {
    const names = parts(path),
      name = names.pop()!;
    const parent = (await this.folder(names, true))!;
    return { parent, name };
  }
  async list(prefix: string) {
    const folder = await this.folder(parts(prefix.replace(/\/$/, "")), false);
    const paths: string[] = [];
    const walk = async (id: string, base: string, depth: number) => {
      if (depth > 4) throw Error("Invalid vault depth");
      for (const file of await this.children(id)) {
        const path = base + file.name;
        parts(path);
        if (file.folder) await walk(file.id, path + "/", depth + 1);
        else paths.push(path);
      }
    };
    if (folder) await walk(folder, prefix.endsWith("/") ? prefix : prefix + "/", 0);
    return paths;
  }
}
const google = "https://www.googleapis.com/drive/v3/files";
const upload = "https://www.googleapis.com/upload/drive/v3/files";
const folderMime = "application/vnd.google-apps.folder";
export class GoogleDriveClient extends Drive implements CloudTransport {
  constructor(
    token: Token,
    private readonly store: StoragePartition,
    private readonly vault: string,
    http: typeof fetch = fetch,
  ) {
    super(token, http);
    personal(store);
    component(vault);
  }
  protected async root() {
    return "root";
  }
  protected async children(parent: string, name?: string) {
    const query = new URLSearchParams({
      q:
        "'" +
        component(parent) +
        "' in parents and trashed=false" +
        (name ? " and name='" + name + "'" : ""),
      fields: "nextPageToken,files(id,name,mimeType)",
      pageSize: "1000",
    });
    const out: Entry[] = [];
    for (;;) {
      const page = await check(await this.request(google + "?" + query)).json();
      for (const f of page.files)
        out.push({ name: f.name, id: f.id, folder: f.mimeType === folderMime });
      if (!page.nextPageToken) return out;
      query.set("pageToken", page.nextPageToken);
    }
  }
  protected async mkdir(parent: string, name: string) {
    const res = await this.request(google, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, parents: [parent], mimeType: folderMime }),
    });
    return (await check(res).json()).id as string;
  }
  // Persist reservations before opening the session. Retries after process death reuse the ID.
  private async reserve(path: string) {
    const id = "gdrive:" + this.vault + ":" + path;
    const existing = async () =>
      (await this.store.list("jobs", { id, kind: "byos_transfer" }))[0]?.checkpoint_json;
    const saved = await existing();
    if (saved) return component(JSON.parse(saved));
    const response = check(await this.request(google + "/generateIds?count=1&space=drive"));
    const fileId = component((await response.json()).ids[0]);
    return personal(this.store).run(async (c) => {
      await c.db.exec(
        "INSERT OR IGNORE INTO jobs(id,scope_key,kind,root_ref,generation,phase,checkpoint_json) VALUES (?,'device','byos_transfer',?,1,'reserved',?)",
        id,
        path,
        JSON.stringify(fileId),
      );
      const [record] = await c.db.query<{ checkpoint_json: string }>(
        "SELECT checkpoint_json FROM jobs WHERE id=?",
        id,
      );
      return component(JSON.parse(record!.checkpoint_json));
    });
  }
  async read(path: string, start?: number, end?: number) {
    const names = parts(path),
      name = names.pop()!;
    const parent = await this.folder(names, false);
    if (!parent) return null;
    const file = await this.lookup(parent, name);
    if (!file) return null;
    const res = check(
      await this.request(google + "/" + component(file.id) + "?alt=media", {
        headers: range(start, end),
      }),
    );
    const etag = res.headers.get("etag");
    if (!etag && path.endsWith("/head.json")) throw Error("Missing Drive ETag");
    return { bytes: new Uint8Array(await res.arrayBuffer()), etag: etag ?? "" };
  }
  async write(path: string, bytes: Bytes, match?: string) {
    guardWrite(path, match);
    if (match !== undefined) {
      const { parent, name } = await this.target(path);
      const file = await this.lookup(parent, name);
      if (!file) throw new CloudConflict();
      check(
        await this.request(upload + "/" + component(file.id) + "?uploadType=media", {
          method: "PATCH",
          body: bytes,
          headers: { "If-Match": match, "Content-Type": "application/json" },
        }),
      );
      return;
    }
    const session = await this.begin(path, bytes.length);
    let offset = 0;
    while (offset < bytes.length) {
      const next = await session.send(offset, bytes.subarray(offset, offset + CHUNK));
      if (next <= offset) throw Error("Upload stalled");
      offset = next;
    }
  }
  async begin(path: string, size: number): Promise<UploadSession> {
    const { parent, name } = await this.target(path);
    if (await this.lookup(parent, name)) throw new CloudConflict();
    const id = await this.reserve(path);
    const res = check(
      await this.request(upload + "?uploadType=resumable", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Upload-Content-Length": String(size) },
        body: JSON.stringify({ id, name, parents: [parent] }),
      }),
    );
    const url = res.headers.get("location");
    if (
      !url ||
      new URL(url).protocol !== "https:" ||
      !new URL(url).hostname.endsWith(".googleapis.com")
    )
      throw Error("Invalid Drive session");
    const transfer = async (init: RequestInit) => {
      const r = await this.request(url, init);
      if (r.status === 308) {
        const header = r.headers.get("Range");
        return header ? Number(header.split("-")[1]) + 1 : 0;
      }
      check(r);
      return size;
    };
    return {
      send: (offset, data) => transfer(chunk(offset, data, size)),
      status: () =>
        transfer({
          method: "PUT",
          headers: { "Content-Range": "bytes */" + size },
          body: new Uint8Array(),
        }),
    };
  }
}

const graph = "https://graph.microsoft.com/v1.0/me/drive";
const behavior = "@microsoft.graph.conflictBehavior";
const item = (id: string) => graph + "/items/" + encodeURIComponent(id);
const child = (parent: string, name: string) =>
  item(parent) + ":/" + encodeURIComponent(name) + ":";
export class OneDriveClient extends Drive implements CloudTransport {
  constructor(token: Token, http: typeof fetch = fetch) {
    super(token, http);
  }
  protected async root() {
    return (await check(await this.request(graph + "/special/approot")).json()).id as string;
  }
  protected async children(parent: string) {
    const out: Entry[] = [];
    let url = item(parent) + "/children";
    while (url) {
      if (new URL(url).origin !== "https://graph.microsoft.com") throw Error("Invalid Graph page");
      const page = await check(await this.request(url)).json();
      for (const f of page.value)
        out.push({ name: f.name, id: f.id, folder: !!f.folder, etag: f.eTag });
      url = page["@odata.nextLink"];
    }
    return out;
  }
  protected async mkdir(parent: string, name: string) {
    const r = await this.request(item(parent) + "/children", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, folder: {}, [behavior]: "fail" }),
    });
    return (await check(r).json()).id as string;
  }
  async read(path: string, start?: number, end?: number) {
    const names = parts(path),
      name = names.pop()!;
    const parent = await this.folder(names, false);
    if (!parent) return null;
    let file = await this.lookup(parent, name);
    if (!file && path.startsWith("vault/objects/") && start !== undefined && start % CHUNK === 0) {
      file = await this.lookup(parent, name + "." + start / CHUNK + ".part");
      start = undefined;
    }
    if (!file) return null;
    // Graph redirects /content. Send Range to the preauthenticated URL directly.
    const url = item(file.id);
    let res: Response;
    if (start !== undefined) {
      const info = await check(await this.request(url)).json();
      const download = info["@microsoft.graph.downloadUrl"];
      if (!download || new URL(download).protocol !== "https:")
        throw Error("Invalid Graph download URL");
      res = check(await this.http(download, { headers: range(start, end) }));
    } else res = check(await this.request(url + "/content"));
    if (!file.etag && path.endsWith("/head.json")) throw Error("Missing Graph ETag");
    return { bytes: new Uint8Array(await res.arrayBuffer()), etag: file.etag ?? "" };
  }
  async write(path: string, bytes: Bytes, match?: string) {
    guardWrite(path, match);
    const { parent, name } = await this.target(path);
    const file = await this.lookup(parent, name);
    if (file?.etag !== match || (!match && file)) throw new CloudConflict();
    const url = file
      ? item(file.id) + "/content"
      : child(parent, name) + "/content?@microsoft.graph.conflictBehavior=fail";
    check(
      await this.request(url, {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          ...(match ? { "If-Match": match } : { "If-None-Match": "*" }),
        },
        body: bytes,
      }),
    );
  }
  private partsUpload(path: string): UploadSession {
    let offset = 0;
    return {
      status: async () => offset,
      send: async (start, data) => {
        if (start !== offset || start % CHUNK) throw Error("Invalid part offset");
        const part = path + "." + start / CHUNK + ".part";
        try {
          await this.write(part, data);
        } catch (e) {
          if (!(e instanceof CloudConflict)) throw e;
          const previous = await this.read(part);
          if (!previous || (await sha256(previous.bytes)) !== (await sha256(data))) throw e;
        }
        offset += data.length;
        return offset;
      },
    };
  }
  async begin(path: string, size: number): Promise<UploadSession> {
    const { parent, name } = await this.target(path);
    if (await this.lookup(parent, name)) throw new CloudConflict();
    const r = await this.request(child(parent, name) + "/createUploadSession", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ item: { name, [behavior]: "fail" } }),
    });
    if ([400, 403, 405, 501].includes(r.status) && path.startsWith("vault/objects/"))
      return this.partsUpload(path);
    const url = (await check(r).json()).uploadUrl;
    if (!url || new URL(url).protocol !== "https:") throw Error("Invalid Graph session");
    const transfer = async (init?: RequestInit) => {
      const response = check(await this.http(url, init));
      if (init && response.status !== 202) return size;
      const info = await response.json();
      return Number(info.nextExpectedRanges[0].split("-")[0]);
    };
    return {
      status: () => transfer(),
      send: (offset, data) => transfer(chunk(offset, data, size)),
    };
  }
}
