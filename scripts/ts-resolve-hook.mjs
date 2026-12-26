function isRelative(specifier) {
  return (
    specifier.startsWith("./") ||
    specifier.startsWith("../") ||
    specifier.startsWith("/") ||
    specifier.startsWith("file:")
  );
}

/**
 * Node 24 strips TypeScript types natively but still requires explicit ESM
 * specifiers. This hook resolves extensionless and .js-mapped workspace
 * imports to the .ts files used by the repository.
 */
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (!isRelative(specifier)) throw error;
    const candidates = [];
    if (specifier.endsWith(".js")) {
      candidates.push(specifier.slice(0, -3) + ".ts");
    } else if (specifier.endsWith(".mjs")) {
      candidates.push(specifier.slice(0, -4) + ".mts");
    } else if (!/\.[a-z]+$/i.test(specifier)) {
      candidates.push(specifier + ".ts", specifier + "/index.ts");
    }
    for (const candidate of candidates) {
      try {
        return await nextResolve(candidate, context);
      } catch {
        // try the next candidate
      }
    }
    throw error;
  }
}
