/** Message d'erreur que l'on peut sélectionner et copier. */
export function ErrorMessage(props: { children: string }) {
  return (
    <p
      className="select-text whitespace-pre-wrap rounded-lg border border-destructive/40 bg-destructive/8 p-3 text-destructive-foreground text-sm"
      role="alert"
    >
      {props.children}
    </p>
  )
}
