// How the app's version is shown to the person: "v0.1.0 (a1b2c3d)". The short code says which source the
// build was made from, so two builds with the same number can be told apart; "dev" marks a copy started
// from the source folder rather than an installed one.
export function versionLabel(info: { version: string; build?: string; packaged?: boolean }): string {
  const extra = [info.build ?? '', info.packaged === false ? 'dev' : ''].filter((x) => x !== '')
  return `v${info.version}${extra.length ? ` (${extra.join(', ')})` : ''}`
}
