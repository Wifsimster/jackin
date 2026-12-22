{
  exec 2>&1
  umask 077
  file=.ssh/authorized_keys
  cd && mkdir -p .ssh && touch "$file" || exit 1
  echo "@ready"
  read -r key || exit 1
  # Le type et le commentaire peuvent différer : seule la clé compte.
  body=${key#* }
  body=${body%% *}
  result=present
  if ! grep -v "^[[:space:]]*#" "$file" | grep -qF "$body"; then
    # Un fichier sans retour à la ligne final collerait les deux clés.
    [ -z "$(tail -c 1 "$file")" ] || echo >>"$file"
    printf "%s\n" "$key" >>"$file" || exit 1
    result=added
  fi
  # SELinux refuse un fichier créé avec la mauvaise étiquette.
  command -v restorecon >/dev/null && restorecon -F .ssh "$file" >/dev/null 2>&1
  # En dernier : JackIn se déconnecte dès qu'il lit la réponse.
  echo "@$result"
  exit 0
}
