{
  [ -r /proc/stat ] && [ -r /proc/meminfo ] || exit 1
  export LC_ALL=C
  # Absent du sh de Git pour Windows.
  { read -r host </proc/sys/kernel/hostname || host=$(uname -n); } 2>/dev/null
  echo "@host $host"
  (. /etc/os-release && echo "@os $PRETTY_NAME") 2>/dev/null
  echo "@cores $(getconf _NPROCESSORS_ONLN 2>/dev/null || nproc 2>/dev/null)"
  echo "@ready"
  # Une mesure par ligne reçue : sans demande de JackIn, rien ne tourne.
  while read -r asked; do
    read -r _ line </proc/stat && echo "@cpu $line"
    read -r line </proc/loadavg && echo "@load $line"
    read -r line </proc/uptime && echo "@uptime $line"
    cat /proc/meminfo /proc/net/dev 2>/dev/null
    echo "@end"
    if [ "$asked" = all ]; then
      # À part : un disque qui ne répond plus ne doit pas arrêter les mesures.
      {
        grep "^[^[:space:]]*[[:space:]]00000000[[:space:]]" /proc/net/route 2>/dev/null |
          while read -r name _ _ _ _ _ metric mask _; do echo "@route $mask $metric $name"; done
        echo "@routes"
        # -l évite les montages réseau. BusyBox ne le connaît pas toujours.
        disks=$(df -Pkl 2>/dev/null)
        [ -n "$disks" ] || disks=$(df -Pk 2>/dev/null)
        echo "$disks" | while read -r line; do echo "@disk $line"; done
        echo "@disks"
      } &
    fi
  done
  exit 0
}
