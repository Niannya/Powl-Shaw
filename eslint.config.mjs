import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "apps/web/**",
      "apps/mobile/android/**",
      "apps/mobile/ios/**",
      "apps/mobile/dist/**",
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
