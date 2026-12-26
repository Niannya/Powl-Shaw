#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";

const required = [
  "MainActivity",
  "TauriActivity",
  "SystemChromePlugin",
  "LegacySecureStorageBridge",
  "ChromeArgs",
  "VaultArgs",
  "PickArgs",
  "BackInterceptArgs",
  "SelectionMenuArgs",
  "VolumeTurnArgs",
  "TakePendingOAuthArgs",
  "SavePngArgs",
  "ClearShareCacheArgs",
  "BackupArgs",
].map((name) => "Lcom/powlshaw/app/" + name + ";");
required.push("Lapp/tauri/plugin/PluginManager;");
const page = 16384;
const mb = (size) => (size / 1e6).toFixed(2) + " MB";

function check(ok, message) {
  if (!ok) throw new Error(message);
}

// APK signing blocks and data descriptors make sequential local-header walks unreliable.
function entries(apk) {
  let end = apk.length - 22;
  for (; end >= Math.max(0, apk.length - 65557); end--) {
    if (
      apk.readUInt32LE(end) === 0x06054b50 &&
      end + 22 + apk.readUInt16LE(end + 20) === apk.length
    )
      break;
  }
  check(end >= 0 && apk.readUInt32LE(end) === 0x06054b50, "Missing ZIP central directory");
  const count = apk.readUInt16LE(end + 10);
  let pos = apk.readUInt32LE(end + 16);
  check(pos + apk.readUInt32LE(end + 12) === end, "Invalid or unsupported ZIP directory");
  const files = new Map();
  for (let i = 0; i < count; i++) {
    check(apk.readUInt32LE(pos) === 0x02014b50, "Invalid ZIP entry " + i);
    const method = apk.readUInt16LE(pos + 10);
    const packed = apk.readUInt32LE(pos + 20);
    const size = apk.readUInt32LE(pos + 24);
    const len = apk.readUInt16LE(pos + 28);
    const name = apk.toString("utf8", pos + 46, pos + 46 + len);
    const local = apk.readUInt32LE(pos + 42);
    const offset = local + 30 + apk.readUInt16LE(local + 26) + apk.readUInt16LE(local + 28);
    check(
      !files.has(name) &&
        apk.readUInt32LE(local) === 0x04034b50 &&
        apk.readUInt16LE(local + 8) === method &&
        offset + packed <= end &&
        apk.toString("utf8", local + 30, local + 30 + apk.readUInt16LE(local + 26)) === name,
      "Duplicate or inconsistent ZIP entry: " + name,
    );
    files.set(name, {
      method,
      offset,
      size,
      read() {
        const raw = apk.subarray(offset, offset + packed);
        check(method === 0 || method === 8, "Unsupported compression: " + name);
        const data = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: size });
        check(data.length === size, "Size mismatch: " + name);
        return data;
      },
    });
    pos += 46 + len + apk.readUInt16LE(pos + 30) + apk.readUInt16LE(pos + 32);
  }
  check(pos === end, "Incomplete ZIP directory");
  return files;
}

function inspectDex(data, name, classes, enums) {
  const u32 = (offset) => data.readUInt32LE(offset);
  const u16 = (offset) => data.readUInt16LE(offset);
  check(
    /^dex\n\d{3}\0$/.test(data.toString("ascii", 0, 8)) &&
      u32(32) === data.length &&
      u32(36) === 112 &&
      u32(40) === 0x12345678,
    "Invalid or unsupported DEX: " + name,
  );
  function table(header, stride) {
    const count = u32(header),
      start = u32(header + 4);
    check(start + count * stride <= data.length, "Invalid DEX table in " + name);
    return (id) => {
      check(id < count, "Invalid DEX index in " + name);
      return start + id * stride;
    };
  }
  const strings = table(56, 4),
    types = table(64, 4),
    protos = table(72, 12);
  const fields = table(80, 8),
    methods = table(88, 8),
    defs = table(96, 32);
  function cursor(pos) {
    return () => {
      let n = 0;
      for (let shift = 0; shift <= 28; shift += 7) {
        const b = data.readUInt8(pos++);
        n += (b & 127) * 2 ** shift;
        if (b < 128) return n;
      }
      throw new Error("Invalid ULEB128 in " + name);
    };
  }
  function string(id) {
    let start = u32(strings(id));
    while (data.readUInt8(start++) & 128) {
      /* skip UTF-16 length */
    }
    const end = data.indexOf(0, start);
    check(end >= 0, "Unterminated DEX string in " + name);
    return data.toString("utf8", start, end);
  }
  const type = (id) => string(u32(types(id)));

  for (let i = 0; i < u32(96); i++) {
    const def = defs(i),
      owner = u32(def),
      descriptor = type(owner);
    classes.add(descriptor);
    const parent = u32(def + 8),
      body = u32(def + 24);
    if (parent === 0xffffffff || type(parent) !== "Ljava/lang/Enum;" || !body) continue;
    const next = cursor(body);
    const statics = next(),
      instances = next(),
      direct = next();
    next(); // virtual_methods_size
    // Encoded field and method lists have independent delta-encoded indices.
    // Some shrinkers drop ACC_ENUM on constants, so also recognize their declared type.
    let constant = false,
      fieldId = 0;
    for (let j = 0; j < statics; j++) {
      fieldId += next();
      const field = fields(fieldId),
        flags = next();
      if (flags & 0x4000 || u16(field + 2) === owner) constant = true;
    }
    if (!constant) continue;
    for (let j = 0; j < instances; j++) {
      next();
      next();
    }
    let found = false,
      methodId = 0;
    for (let j = 0; j < direct; j++) {
      methodId += next();
      const method = methods(methodId),
        flags = next(),
        code = next();
      if (
        (flags & 9) !== 9 ||
        !code ||
        u16(method) !== owner ||
        string(u32(method + 4)) !== "values"
      )
        continue;
      const proto = protos(u16(method + 2));
      if (!u32(proto + 8) && type(u32(proto + 4)) === "[" + descriptor) found = true;
    }
    enums.total++;
    if (!found)
      enums.missing.push(
        name +
          ": " +
          descriptor.slice(1, -1).replaceAll("/", ".") +
          ".values() missing (expected ()[" +
          descriptor +
          ")",
      );
  }
}

function inspectElf(data, abi) {
  check(
    data.readUInt32LE(0) === 0x464c457f &&
      data[4] === 2 &&
      data[5] === 1 &&
      data.readUInt16LE(18) === (abi === "arm64-v8a" ? 183 : 62),
    abi + ": wrong ELF64 header",
  );
  const start = Number(data.readBigUInt64LE(32)),
    stride = data.readUInt16LE(54);
  const count = data.readUInt16LE(56);
  check(stride >= 56 && start + stride * count <= data.length, abi + ": invalid program headers");
  const loads = [];
  for (let i = 0; i < count; i++) {
    const p = start + i * stride;
    if (data.readUInt32LE(p) !== 1) continue;
    const align = data.readBigUInt64LE(p + 48);
    check(align >= page, abi + ": PT_LOAD p_align=" + align + " < 16384");
    check((align & (align - 1n)) === 0n, abi + ": invalid PT_LOAD alignment " + align);
    check(
      data.readBigUInt64LE(p + 8) % align === data.readBigUInt64LE(p + 16) % align,
      abi + ": PT_LOAD offset and address disagree at alignment " + align,
    );
    loads.push(Number(align));
  }
  check(loads.length, abi + ": no PT_LOAD");
  return Math.min(...loads);
}

function verify(path) {
  const apk = readFileSync(path),
    files = entries(apk);
  const errors = [],
    classes = new Set(),
    enums = { total: 0, missing: [] };
  const dex = [...files.keys()].filter((n) => /^classes\d*\.dex$/.test(n));
  check(files.has("classes.dex"), "Missing classes.dex");
  for (const name of dex) inspectDex(files.get(name).read(), name, classes, enums);
  const missing = required.filter((c) => !classes.has(c));
  console.log(
    "APK " +
      mb(apk.length) +
      " | DEX " +
      dex.length +
      " | core classes " +
      (required.length - missing.length) +
      "/" +
      required.length +
      " | enum values() " +
      (enums.total - enums.missing.length) +
      "/" +
      enums.total,
  );
  if (!enums.total) errors.push("No enum constants found");
  errors.push(...enums.missing);
  if (missing.length) errors.push("Missing core classes: " + missing.join(", "));
  const abis = new Set(["arm64-v8a"]);
  for (const [name, file] of files) {
    const match = /^lib\/([^/]+)\/.+\.so$/.exec(name);
    if (!match) continue;
    const abi = match[1];
    abis.add(abi);
    let summary = name + " " + mb(file.size);
    if (abi === "arm64-v8a" || abi === "x86_64") {
      if (file.method !== 0) errors.push(name + " must be uncompressed");
      if (file.offset % page) errors.push(name + " ZIP offset not 16 KiB aligned: " + file.offset);
      summary += " | ZIP method=" + file.method + " offset=" + file.offset;
      try {
        summary += " | min PT_LOAD p_align=" + inspectElf(file.read(), abi);
      } catch (error) {
        errors.push(name + ": " + error.message);
      }
    }
    console.log(summary);
  }
  for (const abi of abis) {
    const name = "lib/" + abi + "/libpowlshaw_client_lib.so";
    if (!files.has(name)) errors.push("Missing " + name);
  }
  if (errors.length) throw new Error(errors.join("\n"));
}

try {
  check(
    process.argv.length === 3,
    "Usage: node scripts/verify-android-release-apk.mjs <path-to-apk>",
  );
  verify(process.argv[2]);
  console.log("PASS Android release APK");
} catch (error) {
  console.error("FAIL Android release APK\n" + error.message);
  process.exitCode = 1;
}
