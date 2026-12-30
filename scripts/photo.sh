# The Mac's windows/pictures.cs: finds the newest pictures of the project and writes each, made small, as one line of output:
#   BILD <tab> path <tab> time in ms <tab> width <tab> height <tab> JPEG as base64
# and then, whenever it changed, which ones there are, the newest first:
#   LISTE <tab> path|time <tab> path|time ...
# Runs until the panel ends it, or until the program that started it is gone.
# Usage: zsh -f photo.sh <folder> [once]
emulate -L zsh

root=${1:A}
once=${2:-}
wide=1200
every=5
keep=12
# The panel draws a picture within a drawing of at most 131072 characters.
most=94000

skip=(Binaries Intermediate DerivedDataCache node_modules Content Engine Cooked StagedBuilds Config ShaderDebugInfo Shaders Autosaves Logs Crashes Temp Pods DerivedData)
pruned=(-name '.*')
for name in $skip; do pruned+=(-o -iname $name); done

work=$(mktemp -d "${TMPDIR:-/tmp}/agent-center.XXXXXX") || exit 1
trap 'rm -rf $work' EXIT
trap 'exit 0' INT TERM HUP PIPE
renice 10 $$ >/dev/null 2>&1

typeset -A sent material
typeset -F SECONDS
told=''
parent=$PPID

# Sets w, h and data; 1 where the file cannot be read (yet), 2 where it is not a picture to look at.
read_small() {
  local file=$1 info to quality size
  info=$(sips -g pixelWidth -g pixelHeight $file 2>/dev/null) || return 1
  w=${${(M)${(f)info}:#*pixelWidth:*}##* }
  h=${${(M)${(f)info}:#*pixelHeight:*}##* }
  [[ $w == <1-> && $h == <1-> ]] || return 1
  # Icons and textures (square, a power of two) are material, not pictures to look at.
  (( w < 320 || h < 160 || (w == h && (w & (w - 1)) == 0) )) && return 2
  to=$(( w < wide ? w : wide ))
  (( h * to > 1000 * w )) && to=$(( 1000 * w / h ))
  (( to < 1 )) && to=1
  # A busy picture is packed a little tighter, and where that is not enough made smaller.
  while true; do
    for quality in 86 78 68 56 42 28; do
      sips -s format jpeg -s formatOptions $quality --resampleWidth $to $file --out $work/small.jpg >/dev/null 2>&1 || return 1
      size=$(stat -f %z $work/small.jpg 2>/dev/null) || return 1
      (( size <= most )) && break
    done
    (( size <= most || to <= 320 )) && break
    to=$(( to * 3 / 4 ))
  done
  data=$(base64 -i $work/small.jpg | tr -d '\n')
  rm -f $work/small.jpg
}

while true; do
  began=$SECONDS
  list=()
  fresh=0
  # Newest first. Links are not followed.
  found=(${(f)"$(find $root -mindepth 1 \( -type d \( $pruned \) -prune \) -o \( -type f \( -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' \) -exec stat -f '%Fm%t%N' {} + \) 2>/dev/null | sort -rn)"})
  for line in $found; do
    (( $#list >= keep )) && break
    stamp=${line%%$'\t'*}
    file=${line#*$'\t'}
    # A tab in a name would break the line apart.
    [[ $file == /* && $file != *$'\t'* ]] || continue
    ms=${stamp%.*}${${stamp#*.}[1,3]}
    key="$file|$ms"
    (( ${+material[$key]} )) && continue
    if (( ! ${+sent[$key]} )); then
      # A few each round: many new ones at once must not hold up the computer.
      (( fresh >= 4 )) && continue
      read_small $file
      case $? in
        1) continue ;;
        2) material[$key]=1; continue ;;
      esac
      print -r -- "BILD"$'\t'"$file"$'\t'"$ms"$'\t'"$w"$'\t'"$h"$'\t'"$data" || exit 0
      sent[$key]=1
      (( fresh++ ))
    fi
    list+=("$key")
  done
  now=${(pj:\t:)list}
  if [[ $now != $told ]]; then
    print -r -- "LISTE"$'\t'"$now" || exit 0
    told=$now
    for old in ${(k)sent}; do
      (( ${list[(Ie)$old]} )) || unset "sent[$old]"
    done
  fi
  [[ -n $once ]] && break
  kill -0 $parent 2>/dev/null || break
  # A large folder is looked through less often: the search is to take a tenth of the time at most.
  integer pause=$(( (SECONDS - began) * 10 ))
  (( pause > 120 )) && pause=120
  (( pause < every )) && pause=$every
  (( fresh >= 4 )) && pause=1
  # Waited for, so that the panel's end is heard at once.
  sleep $pause >/dev/null 2>&1 &
  wait $!
done
