#!/bin/sh
# Sourced after e2e/disposable.sh. parity_run WEB REFLEXD LOG CMD... boots one disposable reflexd and runs CMD against it.
# The path loses every directory that holds hc or herdr-core, so reflexd never starts the live hc.

parity_run() {
  pr_web=$1
  pr_bin=$2
  pr_log=$3
  shift 3
  pr_pw=$(discover_playwright) || exit 3
  pr_ch=$(discover_chromium) || exit 3
  export PLAYWRIGHT_MODULE="$pr_pw" PLAYWRIGHT_CHROMIUM="$pr_ch"
  pr_path=""
  pr_ifs=$IFS
  IFS=:
  for pr_dir in $PATH; do
    [ -e "$pr_dir/hc" ] || [ -e "$pr_dir/herdr-core" ] || pr_path="${pr_path:+$pr_path:}$pr_dir"
  done
  IFS=$pr_ifs
  PATH=$pr_path
  trap disposable_stop EXIT INT TERM
  disposable_boot "$pr_web" "$pr_bin" "$pr_log" || return 1
  # shellcheck disable=SC2154 # disposable_boot sets port, token and work
  DISPOSABLE_PORT=$port DISPOSABLE_TOKEN=$token DISPOSABLE_WORK=$work "$@"
}
