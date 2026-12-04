# Nerd Fonts icons in OpenMono Nerd

OpenMono Nerd is OpenMono with the icons of the Nerd Fonts patcher, one cell
wide. Punch ran the patcher on OpenMono Term (OpenMono with every character one
cell) and then copied only the icons it added into that font: every glyph of the
base stays as it is.

- Patcher: Nerd Fonts Font Patcher v3.5.1 (script 4.27.2),
  https://github.com/ryanoasis/nerd-fonts, release `v3.5.1`, `FontPatcher.zip`
  (SHA-256 `42bcb32145499a35732274c7fc48deb434ad0d2e0e118f98527c1479c6fa251a`).
  The patcher script has an MIT license.
- Options: `--mono --complete --careful`: every icon one cell (600 units), all
  icon sets, and no existing glyph replaced.

## What was changed

The patcher took each icon from its icon font, scaled it and placed it in one
cell of 600 units, and gave it its Nerd Fonts code point. Punch then copied
those icons, as the patcher left them, into OpenMono Nerd. No icon was redrawn
and none was changed in any other way. So the icons in OpenMono Nerd are a
modified version of each icon font: scaled, positioned and moved to other code
points. The OFL and Apache-2.0 notices of those fonts ask that a modified
version says so; this section does.

## Icon sets and their licenses

The `licenses` folder next to this file has one file for each set: its code
points, its upstream repository, the ref and commit the text is from, the
address of the license file at that commit, the copyright line, and then the
license text as upstream has it. This table is the index.

| Icon set | Code points | License (SPDX) | Copyright | Source at commit | File |
| --- | --- | --- | --- | --- | --- |
| Codicons | U+EA60–EC84 | CC-BY-4.0 | Copyright (c) Microsoft Corporation (from the repository's LICENSE-CODE) | [microsoft/vscode-codicons `dbb6555`](https://github.com/microsoft/vscode-codicons/blob/dbb6555160650624bb1719d6264910b1cbe528f2/LICENSE) | `licenses/codicons.txt` |
| Devicons | U+E700–E958 | MIT | Copyright (c) 2015 konpa | [devicons/devicon `54cfe13`](https://github.com/devicons/devicon/blob/54cfe13ac10eaa1ef817a343ab0a9437eb3c2e08/LICENSE) | `licenses/devicons.txt` |
| Hack extra glyphs (heavy angle brackets) | U+276C–2771 | MIT AND Bitstream-Vera | Copyright 2018 Source Foundry Authors; Copyright (c) 2003 by Bitstream, Inc. | [source-foundry/Hack `b47d21f`](https://github.com/source-foundry/Hack/blob/b47d21f808fbf4784565feccde2213ef2af924b3/LICENSE.md) | `licenses/hack-extra-glyphs.txt` |
| Fira Code progress indicators | U+EE00–EE0B | OFL-1.1 | Copyright (c) 2014, The Fira Code Project Authors | [tonsky/FiraCode `eee6db9`](https://github.com/tonsky/FiraCode/blob/eee6db993696aba61ff4eef03698e2987d79910c/LICENSE) | `licenses/fira-code-progress.txt` |
| Font Awesome | U+ED00–F2FF | OFL-1.1 AND CC-BY-4.0 AND MIT | Copyright (c) 2023 Fonticons, Inc. | [FortAwesome/Font-Awesome `deeea78`](https://github.com/FortAwesome/Font-Awesome/blob/deeea78c52bfe00b6e251ffddccf5570d5fdb05e/LICENSE.txt) | `licenses/font-awesome.txt` |
| Font Awesome Extension | U+E200–E2A9 | MIT | Copyright (c) 2017 André Luiz Gava | [AndreLZGava/font-awesome-extension `09d8024`](https://github.com/AndreLZGava/font-awesome-extension/blob/09d80249058ee8018a45da30add4339289dbb466/LICENCE) | `licenses/font-awesome-extension.txt` |
| Font Logos | U+F300–F385 | Unlicense | None (dedicated to the public domain) | [lukas-w/font-logos `e92426e`](https://github.com/lukas-w/font-logos/blob/e92426e28ee5bbf4ca328b33e3a393b7a5045f01/LICENSE) | `licenses/font-logos.txt` |
| Material Design Icons | U+F0001–F1AF0 | Apache-2.0 | No copyright line upstream; the icons are by the Pictogrammers icon group | [Templarian/MaterialDesign-Font `d72e308`](https://github.com/Templarian/MaterialDesign-Font/blob/d72e30826e6797c1b3a2976e71d0d2f790c1a2eb/LICENSE) | `licenses/material-design.txt` |
| Octicons | U+F400–F533, U+2665, U+26A1 | MIT | Copyright (c) 2023 GitHub Inc. | [primer/octicons `680a888`](https://github.com/primer/octicons/blob/680a888079911b37c7690f23aa222de2a499e3dd/LICENSE) | `licenses/octicons.txt` |
| Seti-UI | U+E5FA–E6BB | MIT | Copyright (c) 2014 Jesse Weed | [jesseweed/seti-ui `6c358eb`](https://github.com/jesseweed/seti-ui/blob/6c358eb9ce5cc20bccd72cc4d7179fd485cd8fe7/LICENSE.md) | `licenses/seti-ui.txt` |
| Pomicons | U+E000–E00A | OFL-1.1 | Copyright (c) 2021, Gabriele Lana, with Reserved Font Name Pomicons | [gabrielelana/pomicons `d044782`](https://github.com/gabrielelana/pomicons/blob/d04478259e7be6ca44234661a2752975f977a4fe/LICENSE) | `licenses/pomicons.txt` |
| Powerline Extra Symbols | U+E0A3, U+E0B4–E0C8, U+E0CA, U+E0CC–E0D7, U+2630 | MIT | Copyright (c) 2016 Ryan L McIntyre | [ryanoasis/powerline-extra-symbols `ae05de7`](https://github.com/ryanoasis/powerline-extra-symbols/blob/ae05de7c51f6609479f4f1a4a0f6f65631731c1b/LICENSE) | `licenses/powerline-extra.txt` |
| Powerline Symbols | U+E0A0–E0A2, U+E0B0–E0B3 | MIT | Copyright 2013 Kim Silkebækken and other contributors | [powerline/powerline `429b52f`](https://github.com/powerline/powerline/blob/429b52f2baf7c8e393ed41d76365fad7d0b06984/LICENSE) | `licenses/powerline-symbols.txt` |
| Power Symbols (IEC) | U+23FB–23FE, U+2B58 | MIT | Copyright (c) 2013 Joe Loughry | [jloughry/Unicode `805536f`](https://github.com/jloughry/Unicode/blob/805536fb6f93604da985d80e0c6b099f98f8b4d9/LICENSE.txt) | `licenses/power-symbols.txt` |
| Weather Icons | U+E300–E3E3 | OFL-1.1 | No copyright line upstream. Designs by Lukas Bischoff; icon art from version 1.1 on by Erik Flowers (the README's credits) | [erikflowers/weather-icons `a85ba96`](https://github.com/erikflowers/weather-icons/blob/a85ba96d252d6729eb9a07aa2f0544049b291163/README.md) | `licenses/weather-icons.txt` |
| Nerd Fonts patcher: Braille patterns and the project's own icons | U+2800–28FF, and the Nerd Fonts icons in U+E5FA–E6BB | MIT AND OFL-1.1 | Copyright (c) 2014 Ryan L McIntyre | [ryanoasis/nerd-fonts `b894ea7`](https://github.com/ryanoasis/nerd-fonts/blob/b894ea7803af6aade63d60a4381e006098ec9c4d/LICENSE) | `licenses/nerd-fonts.txt` |

Notes:

- The progress indicators U+EE00–EE0B come from Fira Code, not from Hack: the
  patcher lists them with Hack's extra glyphs under MIT, but the change that
  added them (ryanoasis/nerd-fonts#1733) names Fira Code as their origin.
- Weather Icons has no license file and no copyright line upstream; its README
  says the icons are under the SIL OFL 1.1, credits the designs to Lukas
  Bischoff and the icon art from version 1.1 on to Erik Flowers.
- Font Awesome Extension's `v.0.0.3` tag has no license file; its text is from
  `master`. Four repositories have no tags (Material Design Icons, Pomicons,
  Powerline Extra Symbols, Power Symbols); their commit is the version.

Attribution: the Codicons icons are under Creative Commons Attribution 4.0
International. Font Awesome is in the patcher as the Font Awesome Free 6.5.1
desktop font: its license file puts the font files under the SIL OFL 1.1, the
icons under CC BY 4.0, and the code under MIT. This file and the `licenses`
folder give the attribution and the notices those licenses ask for.
