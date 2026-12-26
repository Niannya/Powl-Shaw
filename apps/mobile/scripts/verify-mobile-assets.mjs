// CI gate: read existing resources only. Never import the generator or write snapshots.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { relative, resolve } from "node:path";
import sharp from "sharp";

const { XMLParser, XMLValidator } = createRequire(
  new URL("../../../tools/legacy-migration/package.json", import.meta.url),
)("fast-xml-parser");
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  parseTagValue: false,
});
const mobile = resolve(import.meta.dirname, "..");
const res = resolve(mobile, "android/app/src/main/res");
const ios = resolve(mobile, "ios/App/App");
const catalog = resolve(ios, "Assets.xcassets");
const web = resolve(mobile, "../web/public");
const day = { bg: "#F7F6F3", ink: "#1B1A18", ring: "#B2342C" };
const night = { bg: "#161412", ink: "#EBE6DE", ring: "#CC6258" };
const tinted = { bg: "#000000", ink: "#FFFFFF", ring: "#9E9E9E" };
const expected = new Set();
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const read = (path) => readFile(path, "utf8");
const rgb = (hex) => Number.parseInt(hex.slice(1), 16);
const legacy = /#(?:F9F8F5|141311|181818)\b/i;

function parseXml(source, path) {
  assert.deepEqual(XMLValidator.validate(source), true, path);
  assert.doesNotMatch(source, legacy, path);
  return parser.parse(source);
}
async function xml(path) {
  return parseXml(await read(path), path);
}

// Use the public moon silhouette as a two-channel stencil, independent of native palettes.
// Solid interiors identify the bird and ring even when both are black in a themed icon.
const brand = (await read(resolve(web, "brand-mark.svg")))
  .replace(/<style>[\s\S]*?<\/style>/, "")
  .replace('color="#1b1a18"', 'color="#000000"')
  .replace("var(--brand-accent, #b2342c)", "#ff0000");
const stencils = new Map();
async function stencil(size, ratio) {
  const key = size + ":" + ratio;
  if (!stencils.has(key)) {
    const padding = 500 * (1 / ratio - 1);
    const svg = brand.replace(
      'viewBox="0 0 1000 1000"',
      `width="${size}" height="${size}" viewBox="${-padding} ${-padding} ${1000 / ratio} ${1000 / ratio}"`,
    );
    stencils.set(key, await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer());
  }
  return stencils.get(key);
}

function checkCorners(data, width, height, background, label) {
  const corners = [0, width - 1, width * (height - 1), width * height - 1];
  for (const index of corners) {
    const pixel = data.readUInt32BE(index * 4);
    assert.equal(pixel & 255, background ? 255 : 0, label + " corner alpha");
    if (background) assert.equal(pixel >>> 8, rgb(background), label + " corner RGB");
  }
}

async function png(path, size, ratio, palette, { transparent = false, mono = false } = {}) {
  expected.add(path);
  const label = relative(mobile, path);
  const image = sharp(path);
  const meta = await image.metadata();
  assert.equal(meta.format, "png", label);
  assert.equal(meta.hasAlpha, transparent, label + " alpha channel");
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [size, size, 4], label);
  checkCorners(data, size, size, transparent ? null : palette.bg, label);
  if (transparent) {
    const composite = await sharp(path)
      .flatten({ background: palette.bg })
      .ensureAlpha()
      .raw()
      .toBuffer();
    checkCorners(composite, size, size, palette.bg, label + " on native background");
  }
  const mask = await stencil(size, ratio);
  let maxSquared = 0,
    birdPixels = 0,
    ringPixels = 0,
    visible = 0;
  const ink = mono ? 0 : rgb(palette.ink),
    ring = mono ? 0 : rgb(palette.ring);
  const bg = rgb(palette.bg);
  for (let i = 0; i < data.length; i += 4) {
    const pixel = data.readUInt32BE(i);
    const alpha = pixel & 255;
    const color = pixel >>> 8;
    if (alpha) {
      visible++;
      const x = ((i / 4) % size) + 0.5 - size / 2;
      const y = Math.floor(i / 4 / size) + 0.5 - size / 2;
      maxSquared = Math.max(maxSquared, x * x + y * y);
    }
    const coverage = mask[i + 3];
    // Antialiasing can incidentally produce #181818 on a black/white boundary.
    // Check every solid pixel against its intended role, including the whole background.
    if (!coverage) {
      if (transparent ? alpha !== 0 : color !== bg)
        assert.fail(label + " unexpected background/artwork at pixel " + i / 4);
    } else if (coverage === 255) {
      const isRing = mask[i] === 255;
      if (isRing) ringPixels++;
      else birdPixels++;
      if (color !== (isRing ? ring : ink) || alpha !== (mono && isRing ? 184 : 255)) {
        const role = isRing ? "ring" : "bird";
        assert.fail(`${label} wrong ${role} RGBA at pixel ${i / 4} (${pixel.toString(16)})`);
      }
    }
    if (mono && color !== 0) assert.fail(label + " monochrome must use black ink");
  }
  assert(birdPixels && ringPixels, label + " missing artwork");
  return { radius: Math.sqrt(maxSquared), birdPixels, ringPixels, visible };
}

async function verifyAndroid() {
  const { application } = (await xml(resolve(res, "../AndroidManifest.xml"))).manifest;
  assert.equal(application.activity["@android:theme"], "@style/AppTheme.NoActionBarLaunch");
  const styles = (await xml(resolve(res, "values/styles.xml"))).resources.style;
  const launch = styles.find((s) => s["@name"] === "AppTheme.NoActionBarLaunch");
  assert.equal(launch["@parent"], "Theme.SplashScreen");
  const items = Object.fromEntries(launch.item.map((i) => [i["@name"], i["#text"]]));
  assert.equal(items.windowSplashScreenAnimatedIcon, "@drawable/ic_splash_logo");
  assert.equal(items.windowSplashScreenBackground, "@color/ps_splash_bg");
  const layers = (await xml(resolve(res, "drawable/splash.xml")))["layer-list"].item;
  assert.deepEqual(
    layers.map((l) => l["@android:drawable"]),
    ["@color/ps_splash_bg", "@drawable/ic_splash_logo"],
  );
  assert.equal(layers[1]["@android:gravity"], "center");
  for (const [attr, name] of [
    ["icon", "ic_launcher"],
    ["roundIcon", "ic_launcher_round"],
  ]) {
    assert.equal(application["@android:" + attr], "@mipmap/" + name);
    for (const dir of ["mipmap-anydpi-v26", "mipmap-night-anydpi-v26"]) {
      const adaptive = (await xml(resolve(res, dir, name + ".xml")))["adaptive-icon"];
      for (const role of ["background", "foreground", "monochrome"]) {
        const type = role === "background" ? "color" : "mipmap";
        assert.equal(adaptive[role]["@android:drawable"], "@" + type + "/ic_launcher_" + role);
      }
    }
  }
  const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
  for (const [suffix, palette] of [
    ["", day],
    ["-night", night],
  ]) {
    const values = resolve(res, "values" + suffix);
    const colors = (await xml(resolve(values, "colors.xml"))).resources.color;
    const launcher = (await xml(resolve(values, "ic_launcher_background.xml"))).resources.color;
    const byName = Object.fromEntries([...colors, launcher].map((c) => [c["@name"], c["#text"]]));
    assert.equal(byName.ic_launcher_background, palette.bg);
    assert.equal(byName.ps_splash_bg, palette.bg);
    assert.equal(byName.colorAccent, palette.ring);
    assert.equal(byName.colorPrimary, suffix ? palette.bg : palette.ink);
    assert.equal(byName.colorPrimaryDark, byName.colorPrimary);
    for (const [bucket, d] of Object.entries(densities)) {
      const dir = resolve(res, `mipmap${suffix}-${bucket}`);
      for (const icon of ["ic_launcher.png", "ic_launcher_round.png"]) {
        await png(resolve(dir, icon), 48 * d, 0.68, palette);
      }
      const logo = await png(
        resolve(res, `drawable${suffix}-${bucket}/ic_splash_logo.png`),
        288 * d,
        0.5,
        palette,
        { transparent: true },
      );
      const foreground = await png(
        resolve(dir, "ic_launcher_foreground.png"),
        108 * d,
        0.54,
        palette,
        { transparent: true },
      );
      const label = (suffix ? "night " : "day ") + bucket;
      function measure(name, { radius }, limit, safe) {
        const dp = radius / d;
        assert(
          dp <= limit && dp <= safe,
          `${label} ${name}: ${dp}dp exceeds ${limit}dp (safe ${safe}dp)`,
        );
        return `${name} ${radius.toFixed(6)}px / ${dp.toFixed(6)}dp`;
      }
      const report = [
        measure("splash", logo, 72.81, 96),
        measure("foreground", foreground, 30.02, 33),
      ];
      if (!suffix) {
        const mono = await png(resolve(dir, "ic_launcher_monochrome.png"), 108 * d, 0.54, palette, {
          transparent: true,
          mono: true,
        });
        report.push(
          measure("monochrome", mono, 30.02, 33),
          `bird ${mono.birdPixels} @255, ring ${mono.ringPixels} @184`,
        );
      }
      console.log(label, report.join(", "));
    }
  }
}

async function verifyStoryboard() {
  const path = resolve(ios, "Base.lproj/LaunchScreen.storyboard");
  const source = await read(path);
  assert.doesNotMatch(source, /scaleAspectFill/);
  const { document } = parseXml(source, path);
  for (const key of ["useAutolayout", "launchScreen", "useSafeAreas", "useTraitCollections"])
    assert.equal(document["@" + key], "YES", key);
  const controller = document.scenes.scene.objects.viewController;
  assert.equal(controller["@id"], document["@initialViewController"]);
  const view = controller.view;
  const guide = view.viewLayoutGuide;
  assert.equal(guide["@key"], "safeArea");
  assert.equal(view.color["@key"], "backgroundColor");
  assert.equal(view.color["@name"], "SplashBackground");
  assert.equal(document.resources.namedColor["@name"], "SplashBackground");
  assert.equal(document.resources.image["@name"], "SplashMark");
  const image = view.subviews.imageView;
  assert.equal(image["@image"], "SplashMark");
  assert.equal(image["@contentMode"], "scaleAspectFit");
  assert.equal(image["@translatesAutoresizingMaskIntoConstraints"], "NO");
  const aspect = image.constraints.constraint;
  assert.equal(aspect["@firstAttribute"], "width");
  assert.equal(aspect["@secondItem"], image["@id"]);
  assert.equal(aspect["@secondAttribute"], "height");
  assert.equal(aspect["@multiplier"], "15:11");
  // Two required caps plus one high-priority equality give 56% of min(width, height).
  const constraints = view.constraints.constraint;
  assert.equal(constraints.length, 5);
  for (const [first, second, relation = "equal", priority = "1000"] of [
    ["centerX", "centerX"],
    ["centerY", "centerY"],
    ["width", "width", "lessThanOrEqual"],
    ["width", "height", "lessThanOrEqual"],
    ["width", "width", "equal", "999"],
  ]) {
    assert(
      constraints.some(
        (c) =>
          c["@firstItem"] === image["@id"] &&
          c["@secondItem"] === guide["@id"] &&
          c["@firstAttribute"] === first &&
          c["@secondAttribute"] === second &&
          (c["@relation"] ?? "equal") === relation &&
          (c["@priority"] ?? "1000") === priority &&
          Number(c["@multiplier"] ?? 1) === (first === "width" ? 0.56 : 1) &&
          Number(c["@constant"] ?? 0) === 0,
      ),
      `Missing safe area constraint ${first} ${relation} ${second}`,
    );
  }
}

const fontSha = "b7c204380aac6338c89426a73e30aa2ee595fb48e49ef15da52e85d62439f2d9";
// Pin the ordered, positioned glyph paths independently of the generator and its metadata.
const outlineSha = "c6f91afb136ba6aa31ce5efc498f561072edbbf6c48b111481c3423cf859bea3";
async function verifyVector(path, palette) {
  const source = await read(path);
  assert.doesNotMatch(source, /<(?:[\w-]+:)?(?:text|tspan|image|use|style|script)\b/i, path);
  const { svg } = parseXml(source, path);
  assert.equal(svg["@viewBox"], "0 0 600 440");
  assert(
    source.includes(`Newsreader 500 | SHA-256: ${fontSha} | +0.22em | POWLSHAW · EST. 2017`),
    path,
  );
  const [moon, wordmark] = svg.g;
  assert.equal(moon["@id"], "moon");
  assert.equal(moon["@transform"], "translate(120 0) scale(0.36)");
  assert.equal(moon.path["@fill"], palette.ring);
  assert.equal(moon.g.length, 2);
  const original = parseXml(brand, "brand-mark.svg").svg;
  assert.equal(moon.path["@d"], original.g[0].path["@d"]);
  for (const [i, group] of moon.g.entries()) {
    const reference = i === 0 ? original.defs.mask.g : original.g[1];
    assert.equal(group["@transform"], reference["@transform"]);
    assert.equal(group.path.length, 2);
    for (const [j, shape] of group.path.entries()) {
      assert.equal(shape["@d"], reference.path[j]["@d"], path);
      assert.equal(shape["@fill"], i === 0 ? palette.bg : palette.ink);
      if (i === 0) {
        assert.equal(shape["@stroke"], palette.bg);
        assert.equal(shape["@stroke-width"], reference.path[j]["@stroke-width"]);
      }
    }
  }
  assert.equal(wordmark["@id"], "wordmark");
  assert.equal(wordmark["@fill"], palette.ink);
  const paths = wordmark.path.map((p) => p["@d"]);
  assert.equal(paths.length, 17);
  assert.equal(sha256(paths.join("\n")), outlineSha, path + " Newsreader outlines");
  const { data, info } = await sharp(Buffer.from(source))
    .flatten({ background: palette.bg })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [600, 440]);
  checkCorners(data, 600, 440, palette.bg, path);
  const pixels = (start, end, color) => {
    let count = 0;
    for (let i = start * 600 * 4; i < end * 600 * 4; i += 4)
      if (data.readUInt32BE(i) >>> 8 === color) count++;
    return count;
  };
  assert(
    pixels(0, 360, rgb(palette.ink)) > 10000 && pixels(0, 360, rgb(palette.ring)) > 5000,
    path + " moon",
  );
  assert(pixels(360, 440, rgb(palette.ink)) > 500, path + " wordmark");
  console.log(relative(catalog, path), paths.length, "outlined glyphs, corners", palette.bg);
}

async function verifyIos() {
  await verifyStoryboard();
  assert.equal(
    sha256(await readFile(resolve(web, "fonts/Newsreader-Roman-latin.b7c204380aac6338.woff2"))),
    fontSha,
  );
  console.log("Newsreader 500 SHA-256", fontSha);
  const icons = "AppIcon.appiconset",
    marks = "SplashMark.imageset",
    colors = "SplashBackground.colorset";
  const load = async (set) => JSON.parse(await read(resolve(catalog, set, "Contents.json")));
  const app = await load(icons),
    splash = await load(marks),
    background = await load(colors);
  assert.equal(splash.properties["preserves-vector-representation"], true);
  assert.deepEqual([app.images.length, splash.images.length, background.colors.length], [3, 2, 2]);
  function appearance(entries, name) {
    const entry = entries.find((e) => (e.appearances?.[0].value ?? "any") === name);
    assert.equal(entry.idiom, "universal");
    assert.deepEqual(
      entry.appearances,
      name === "any" ? undefined : [{ appearance: "luminosity", value: name }],
    );
    return entry;
  }
  for (const [name, palette] of [
    ["any", day],
    ["dark", night],
    ["tinted", tinted],
  ]) {
    const icon = appearance(app.images, name);
    assert.equal(icon.size, "1024x1024");
    assert.equal(icon.platform, "ios");
    assert.match(icon.filename, /^[\w@.-]+\.png$/);
    const transparent = name === "dark";
    const { visible, birdPixels, ringPixels } = await png(
      resolve(catalog, icons, icon.filename),
      1024,
      0.68,
      palette,
      { transparent },
    );
    console.log(
      "iOS",
      name,
      "corner alpha",
      transparent ? 0 : 255,
      "visible",
      visible,
      "solid bird",
      birdPixels,
      "solid ring",
      ringPixels,
    );
    if (name === "tinted") continue;
    const { color } = appearance(background.colors, name);
    assert.equal(color["color-space"], "srgb");
    assert.equal(Number(color.components.alpha), 1);
    const channels = ["red", "green", "blue"].map((key) => Number(color.components[key]));
    assert.deepEqual(channels, [...Buffer.from(palette.bg.slice(1), "hex")]);
    const vector = appearance(splash.images, name);
    assert.equal(vector.scale, undefined);
    assert.match(vector.filename, /^[\w.-]+\.svg$/);
    const path = resolve(catalog, marks, vector.filename);
    expected.add(path);
    await verifyVector(path, palette);
  }
}

async function verifyInventory(root) {
  const files = await readdir(root, { recursive: true });
  const images = files.filter((file) => /\.(png|svg)$/i.test(file));
  const orphans = images.filter((file) => !expected.has(resolve(root, file)));
  assert.deepEqual(orphans, [], relative(mobile, root) + " orphan assets");
  for (const file of files.filter((file) => /\.(xml|json)$/i.test(file))) {
    const contents = await read(resolve(root, file));
    assert.doesNotMatch(contents, legacy, file);
    if (file.endsWith(".json")) JSON.parse(contents);
  }
  console.log(relative(mobile, root), images.length, "images, 0 orphans, 0 stale palettes");
}

await verifyAndroid();
await verifyIos();
await verifyInventory(res);
await verifyInventory(catalog);
console.log("Mobile asset verification passed.");
