#compdef scrynet
_scrynet() {
  _arguments \
    '(-h --help)'{-h,--help}'[show help]' \
    '(-v --version)'{-v,--version}'[print version]' \
    '--export[export URL as markdown/HTML/EPUB]:url:' \
    '--dump[dump URL content]:url:' \
    '--json[JSON output for --dump]' \
    '--format[export format]:format:(md html epub)' \
    '--import-bookmarks[import bookmarks file]:file:_files' \
    '--export-bookmarks[export bookmarks format]:format:(json html)' \
    '--bookmark-format[bookmark import format]:format:(json html)' \
    '--completions[print shell completion]:shell:(bash zsh fish)' \
    '--man[print man page]' \
    '*:url:_urls'
}
compdef _scrynet scrynet
