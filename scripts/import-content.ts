import { readFileSync, mkdirSync, copyFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
const source =
  process.env.PET_SOURCE_DIR ??
  "C:/Users/bnqzz/.codex/plugins/cache/created-by-me-remote/gpt-c7b0ded775dd7b3ac27954f319c91e31/0.17.1/skills/instructions";
const dest = "content/private";
mkdirSync(join(dest, "images"), { recursive: true });
mkdirSync(join(dest, "sources"), { recursive: true });
const hash = (b: Buffer | string) =>
  createHash("sha256").update(b).digest("hex");
const files = [
  "references/PET_English_Question_Bank.md",
  "references/PET_Set_Manifest.md",
  "references/PET_Authoritative_ID_Bindings.md",
  "references/PET_Assessment_Rubric.md",
  "assets/image-map.json",
  ...Array.from({ length: 6 }, (_, i) => `references/run-sheets/SET-0${i}.md`),
];
const provenance = files.map((path) => {
  const b = readFileSync(join(source, path));
  copyFileSync(
    join(source, path),
    join(dest, "sources", path.replaceAll("/", "__")),
  );
  return { path, sha256: hash(b), bytes: b.length };
});
const map = JSON.parse(
  readFileSync(join(source, "assets/image-map.json"), "utf8"),
);
for (const [id, a] of Object.entries(map.cards) as [
  string,
  { path: string; sha256: string; size_bytes: number },
][]) {
  const b = readFileSync(join(source, a.path));
  if (hash(b) !== a.sha256 || b.length !== a.size_bytes)
    throw Error(`Asset mismatch ${id}`);
  copyFileSync(join(source, a.path), join(dest, "images", `${id}.jpg`));
}
const sets = Array.from({ length: 6 }, (_, i) => {
  const id = `SET-0${i}`,
    file = `references/run-sheets/${id}.md`,
    text = readFileSync(join(source, file), "utf8").replaceAll("\r\n", "\n");
  const questions = (part: number) =>
    [
      ...text.matchAll(
        new RegExp(
          "### (S\\d+-P" + part + "-Q\\d+)\\n([\\s\\S]*?)(?=\\n### |\\n## |$)",
          "g",
        ),
      ),
    ].map((m) => {
      const blocks = [...m[2].matchAll(/```text\n([\s\S]*?)\n```/g)];
      return {
        id: m[1],
        text: blocks[0][1],
        followup: blocks[1]?.[1] ?? null,
        source: `${file}#${m[1]}`,
      };
    });
  const cards = Object.fromEntries(
    [...text.matchAll(/### (P2-\d+[AB])\n([\s\S]*?)(?=\n### |\n## )/g)].map(
      (m) => [
        m[1],
        {
          id: m[1],
          intro: m[2].match(/```text\n([\s\S]*?)\n```/)![1],
          asset: map.cards[m[1]],
          source: `${file}#${m[1]}`,
        },
      ],
    ),
  );
  const p3 = text.split("## Part 3")[1].split("## Part 4")[0],
    p3id = `P3-0${i}`,
    options = p3
      .match(/PRIVATE OPTIONS \(\d+\): (.+)/)![1]
      .replace(/\.$/, "")
      .split("; ");
  const set = {
    id,
    title: i === 0 ? "示例练习" : `练习 ${i}`,
    p1: questions(1),
    p2: cards,
    p3: {
      id: p3id,
      intro: p3.match(/```text\n([\s\S]*?)\n```/)![1],
      options,
      asset: map.cards[p3id],
      source: `${file}#Part-3`,
    },
    p4: questions(4),
  };
  if (
    set.p1.length !== 8 ||
    set.p4.length !== 5 ||
    Object.keys(cards).length !== 2 ||
    !set.p3.intro.endsWith("All right? Now, talk together.")
  )
    throw Error(`Incomplete ${id}`);
  return set;
});
writeFileSync(
  join(dest, "pack.json"),
  JSON.stringify(
    {
      version: "pet-local-0.1.0",
      reviewStatus: "imported-awaiting-human-content-and-audio-review",
      sets,
    },
    null,
    2,
  ),
);
writeFileSync(
  "content/source-register.json",
  JSON.stringify(
    {
      pluginVersion: "0.17.1",
      releaseId: "pluginrel_6aca3fdf54f081918b24bd788d1928f6",
      importedAt: new Date().toISOString(),
      usage:
        "Private local development only; source images and verbatim text excluded from Git.",
      files: provenance,
      assets: map.cards,
    },
    null,
    2,
  ),
);
console.log(
  "Imported 6 sets, 78 main questions, 18 hash-verified original images. Content and audio review remains pending.",
);
