/** Numeric release or major selector, as printed by Node, npm or a numeric .nvmrc. */
export function versionMajor(version) {
  const match = /^v?(0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){0,2}$/.exec(version.trimEnd());
  return match ? Number(match[1]) : undefined;
}

export function meetsMinimumMajor(version, minimum) {
  const major = versionMajor(version);
  return major !== undefined && major >= minimum;
}
