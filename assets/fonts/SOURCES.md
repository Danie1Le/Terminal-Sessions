# Bundled fonts: sources

Every file here is the upstream project's own release file, byte for byte: no subsetting, conversion or renaming inside the font. Each licence file is upstream's text verbatim. `.gitattributes` keeps git from changing their line endings. To update a family, download its official release with `gh release download`, copy the same files across unchanged, and update this table.

| Folder | Files | Licence | Source (official GitHub release) |
| --- | --- | --- | --- |
| `geist/` | `Geist[wght].woff2` (from `geist-font/Geist/webfonts/`) | `OFL.txt` (from `geist-font/OFL.txt`), OFL 1.1, no Reserved Font Name | Geist v1.9.2, `geist-font-v1.9.2.zip`, https://github.com/vercel/geist-font/releases/tag/v1.9.2 |
| `geist-mono/` | `GeistMono[wght].woff2` (from `geist-font/GeistMono/webfonts/`) | `OFL.txt`, the same file as `geist/` | Geist v1.9.2, as above |
| `ibm-plex-sans/` | `IBMPlexSans-Regular.woff2`, `-Medium`, `-SemiBold` (from `ibm-plex-sans/fonts/complete/woff2/`) | `LICENSE.txt` (from `ibm-plex-sans/LICENSE.txt`), OFL 1.1, Reserved Font Name "Plex" | IBM Plex Sans 1.3.6, `ibm-plex-sans.zip`, https://github.com/IBM/plex/releases/tag/%40ibm%2Fplex-sans%401.3.6 |
| `ibm-plex-mono/` | `IBMPlexMono-Regular.woff2`, `-Medium` (from `ibm-plex-mono/fonts/complete/woff2/`) | `LICENSE.txt` (from `ibm-plex-mono/LICENSE.txt`), OFL 1.1, Reserved Font Name "Plex" | IBM Plex Mono 2.5.0, `ibm-plex-mono.zip`, https://github.com/IBM/plex/releases/tag/%40ibm%2Fplex-mono%402.5.0 |
| `public-sans/` | `PublicSans-Regular.woff2`, `-Medium`, `-SemiBold` (from `fonts/webfonts/`) | `OFL.txt` and `LICENSE.md` (from the zip's root), OFL 1.1, no Reserved Font Name | Public Sans v2.001, `public-sans-v2.001.zip`, https://github.com/uswds/public-sans/releases/tag/v2.001 |
| `jetbrains-mono/` | `JetBrainsMono-Regular.woff2`, `-Medium` (from `fonts/webfonts/`) | `OFL.txt` (from the zip's root), OFL 1.1, no Reserved Font Name | JetBrains Mono 2.304, `JetBrainsMono-2.304.zip`, https://github.com/JetBrains/JetBrainsMono/releases/tag/v2.304 |

SHA-256 of each file as downloaded:

```
3626eba547294501c8a4d662c7d9ea3b49734409a4c5a1ccf12fa86429b1687e  geist/Geist[wght].woff2
5d93ee62680bbec1abc5405c2658311f9396f6f9a821ef8551ec463887e600d4  geist-mono/GeistMono[wght].woff2
021caa749f89fecd7c2e40a50499de29e84d2bc19251659b47d499c2fbfffc17  geist/OFL.txt, geist-mono/OFL.txt
78efbe80177406a1b80d5925e706e3366290bf0d5309d7b0bd2d7f0d607f3c4c  ibm-plex-sans/IBMPlexSans-Regular.woff2
0497fab52b9c10f9efbec00be509b16d449a1e277098f03af929ef1e7cbddb54  ibm-plex-sans/IBMPlexSans-Medium.woff2
0fe2655c3c88b0b4c578b0046333fde7fb60d18419b9d07b4a1e115ac893e7f6  ibm-plex-sans/IBMPlexSans-SemiBold.woff2
ba204497f16b6d334cee9d1e963a831b73e3a56e1d6300a8489d18df7214b350  ibm-plex-mono/IBMPlexMono-Regular.woff2
33faf307fa6031fb4062276d7320a6d632de890cbb347576fd80cfa01077bc25  ibm-plex-mono/IBMPlexMono-Medium.woff2
7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da  ibm-plex-sans/LICENSE.txt, ibm-plex-mono/LICENSE.txt
f3931c3c3ec5301043634ac8f39bcfa7b30d29181864f2fd0c3e6796feacc471  public-sans/PublicSans-Regular.woff2
26cedea8665bacddb7c2d9e22327cdfcfc00c517d1b9aef4c3e4dc54d792a1e4  public-sans/PublicSans-Medium.woff2
f99ffc265cc790e0f058a9f430a465c88996008327abb0f8561cb713add40d73  public-sans/PublicSans-SemiBold.woff2
157a9e77f7580246e97c769490e2e977ae94399f9d30f4556015c41fe8c28bac  public-sans/OFL.txt
82f0d3cad45f264192db156360b4a710fe7060885f6aa261e6539f13cb9eb0d9  public-sans/LICENSE.md
a9cb1cd82332b23a47e3a1239d25d13c86d16c4220695e34b243effa999f45f2  jetbrains-mono/JetBrainsMono-Regular.woff2
086c48dfbea9ddaff1320f7e09399b8e2924e88ce67453721255db3bdbb5a353  jetbrains-mono/JetBrainsMono-Medium.woff2
30f0c136e3c88e422d0791acd97238870f9054a9729bc34cf2ff0d4ed8cac4ad  jetbrains-mono/OFL.txt
```
