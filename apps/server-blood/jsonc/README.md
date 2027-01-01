# JSONC

## JSONC formatting gaps

| From               | Input                                             | To and effect                                                                                  |
| ------------------ | ------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Any                | Start scan for next token                         | Inline                                                                                         |
| Inline or NewLine  | Blank                                             | Same                                                                                           |
| Inline or NewLine  | Line break                                        | NewLine                                                                                        |
| Inline or NewLine  | Clean token                                       | Same, edits allowed                                                                            |
| Inline or NewLine  | Unknown token, lexical error or invalid adjacency | BrokenInline or BrokenLine respectively                                                        |
| Either broken case | Propose whitespace change                         | Suppress edit, keep line placement for comment handling                                        |
| Any                | Inline block or line comment                      | Block comments leave spacing flexible. Line comments hold the required newline and indentation |
