// Version, notes et publication, à partir des titres de commits. Lancé par publication.yml.
export default {
  branches: ["main"],
  plugins: [
    [
      "@semantic-release/commit-analyzer",
      {
        preset: "conventionalcommits",
        // Avant la 1.0, une rupture ne fait pas passer en 1.0.0. À retirer le jour où on le veut.
        releaseRules: [{ breaking: true, release: "minor" }],
      },
    ],
    [
      "@semantic-release/release-notes-generator",
      {
        preset: "conventionalcommits",
        presetConfig: {
          formatNoteTitle: () => "Changements importants",
          types: [
            { type: "feat", section: "Nouveautés" },
            { type: "fix", section: "Corrections" },
            { type: "perf", section: "Performances" },
            { type: "revert", section: "Retours en arrière" },
          ],
        },
        writerOpts: {
          headerPartial: () => "",
          // Les notes sont publiques, le code est privé : ni commit, ni numéro de PR. Repart du
          // titre brut, car `subject` contient déjà des liens vers le dépôt du code.
          commitPartial: (_, { scope, header }) => {
            const text = header.replace(/^\w+(\([^()]+\))?!?: /, "").replace(/\s*\(#\d+\)$/, "")
            return scope ? `**${scope} :** ${text}` : text
          },
        },
      },
    ],
    "./scripts/release/jackin-releases.mjs",
    // Copie pour ceux qui consultent le dépôt du code. Sans latest.json : privé, il ne peut pas
    // servir les mises à jour, que l'application lit dans jackin-releases.
    [
      "@semantic-release/github",
      {
        assets: ["installeur/*.exe", "installeur/*.msi"],
        releaseNameTemplate: "JackIn <%= nextRelease.version %>",
        successCommentCondition: false,
        failCommentCondition: false,
        releasedLabels: false,
      },
    ],
  ],
}
