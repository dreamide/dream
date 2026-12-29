const config = {
  plugins: {
    "@tailwindcss/postcss": {
      // Anchor Tailwind's content scan to the repo root so workspace builds
      // invoked from package subdirectories still
      // scan `src/` instead of defaulting to `process.cwd()`.
      base: import.meta.dirname,
    },
  },
};

export default config;
