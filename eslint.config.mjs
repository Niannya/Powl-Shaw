import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "apps/web/**",
      "apps/mobile/android/**",
      "apps/mobile/ios/**",
      "apps/mobile/dist/**",
      "apps/mobile/vendor/**",
      "apps/client/dist/**",
      "apps/client/src-tauri/**",
      "apps/revocation-hub/dist/**",
      "packages/reader-foliate/vendor/**",
      "**/.next/**",
      "**/coverage/**",
      "**/.local-data/**",
      "**/.localdata/**",
      "**/.local-storage/**",
      "**/.shared-local-data/**",
      "**/.shared-local-storage/**",
      "**/.worktrees/**",
      "**/.dsh-ops/**",
    ],
  },
  ...tseslint.configs.recommended,
);
