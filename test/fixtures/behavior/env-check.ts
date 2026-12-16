export function readEnv(): Record<string, string | null> {
  return {
    fireworks: process.env.FIREWORKS_API_KEY ?? null,
    apiKey: process.env.API_KEY ?? null,
    token: process.env.SOME_TOKEN ?? null,
    secret: process.env.MY_SECRET ?? null,
    home: process.env.HOME ?? null,
    tmp: process.env.TMPDIR ?? null,
  };
}
