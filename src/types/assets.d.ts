// Committed so `tsc --noEmit` passes on a fresh checkout (CI), where the
// git-ignored expo-env.d.ts that `expo start` generates does not exist.
declare module '*.module.css' {
  const classes: Readonly<Record<string, string>>;
  export default classes;
}
declare module '*.css';
