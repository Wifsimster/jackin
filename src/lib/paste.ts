/** Retire les caractères de contrôle : un texte copié ne doit pas pouvoir piloter le terminal. */
export const cleanPaste = (text: string) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: c'est l'objet de la fonction
  text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "")

export const isMultiline = (text: string) => /[\r\n]/.test(text)
