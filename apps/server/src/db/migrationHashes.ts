// Drizzle hashed the checkout's SQL verbatim before these migrations were pinned to LF.
// For each shipped journal entry, these are the SHA-256s of its original LF and CRLF bytes.
const legacyMigrationHashes = [
  {
    tag: '0000_init', when: 1794790276246,
    lf: '4818cc7e56c68bfd588bb0073507a3107b886cd181628909a7f72f2fc246ce5a',
    crlf: '5432ad3c43e0fd020da4812a674128108549c7f1c2e4e0591df35ca4c189303d',
  },
  {
    tag: '0001_citations_triggers', when: 1794790276557,
    lf: '1c9608b5f3f078d277b9e69087d1241edc121301df78f1eff5f26397f864c4ea',
    crlf: '9c12360af5e19fabbf692ec2fc111730998e78545921dad5b27dfd2938f093a3',
  },
  {
    tag: '0002_m2', when: 1794819537248,
    lf: '4582f7403786ab6a736b630e6300a64817bf4875eea45495ef7c81c953f95f56',
    crlf: '4c9d33d8f8e0c3fa3f30a264f80597042952f2db611168418d9c2d5bd3e20896',
  },
  {
    tag: '0003_api', when: 1795146245485,
    lf: '24345097288a685ba7a5edd66b6d642ec53de4822619b9339ecd5234d3358dc9',
    crlf: '64d95f880b117e45998114edb832dd0ebccfa237a31c963e657be14d17c9cf72',
  },
  {
    tag: '0004_study_path', when: 1795154721756,
    lf: '49d947d3558752dd1912a7f33ea434eee26becd4c2fe4b2615b19dd89a70a7cf',
    crlf: '70db9fe189ac097865805a86b1cfbedecd27962c6698e1776e16ee480136b776',
  },
  {
    tag: '0005_overview', when: 1795503930389,
    lf: '0db35a20fb17086446152859a412470b6e9cf52e7c8e5736d13fe67b754ff12b',
    crlf: '52e1026fd1ae972e34bef8331219fb77796451387a5600205e954a0358fe5bc6',
  },
] as const;

export function migrationHashesMatch(tag: string, when: number, applied: string, checkout: string): boolean {
  if (applied === checkout) return true;
  const original = legacyMigrationHashes.find(m => m.tag === tag && m.when === when);
  if (!original) return false;
  return (applied === original.crlf && checkout === original.lf) ||
         (applied === original.lf && checkout === original.crlf);
}
