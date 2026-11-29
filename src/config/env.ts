/**
 * A setting from the environment. Empty, or a literal "${…}" (Claude Desktop passes the template
 * through when an optional user_config field is left blank), means unset — so a blank token field
 * is never read as a token.
 */
export function envSetting(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env[name]?.trim();
  return value && !value.startsWith('${') ? value : undefined;
}
