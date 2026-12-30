# Third-party notices

PrepForge Chess includes or adapts the work below. Each package's own license
file ships with it in `node_modules/` or the Python environment.

## Code adapted into this repository

### scalachess `Divider` (MIT)

`web-src/coach/material.js` and `web-src/train-lucky-crit.js` adapt the game-phase
division from [lichess-org/scalachess](https://github.com/lichess-org/scalachess)
(`Divider.scala`).

```
Copyright (c) 2012-2014 Thibault Duplessis

The MIT license

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is furnished
to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

### Maia3 (AGPL-3.0)

`web-src/engine/maia3-tokenizer.js` and `web-src/engine/maia3-inference.js` port
parts of [CSSLab/maia3](https://github.com/CSSLab/maia3), by the University of Toronto's
Computational Social Science Lab, and the browser loads
Maia3 model weights. This is why PrepForge Chess is AGPL-3.0-or-later today.

### Lichess accuracy method

Win chances and move and game accuracy follow the method Lichess publishes at
<https://lichess.org/page/accuracy>. The code is this project's own.

## Installed on the server

[psycopg](https://github.com/psycopg/psycopg) is LGPL-3.0 and
[certifi](https://github.com/certifi/python-certifi) MPL-2.0, both used unmodified. The
other Python packages (`uv.lock`) are under MIT, BSD, Apache-2.0, ISC, PSF or Unlicense
terms.

## Bundled with the web app

| Package | License |
| --- | --- |
| [Stockfish](https://github.com/official-stockfish/Stockfish), built by [fast-web-stockfish](https://github.com/unloke/fast-web-stockfish) | GPL-3.0, runs as a separate program in its own Web Worker; its `LICENSE` and `SOURCE.txt` ship next to the engine files |
| [chess.js](https://github.com/jhlywa/chess.js) | BSD-2-Clause (below) |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) | MIT |
| [TensorFlow.js](https://github.com/tensorflow/tfjs) core and WebGL/WebGPU backends | Apache-2.0 |
| [Geist](https://github.com/vercel/geist-font) and [Source Serif 4](https://github.com/adobe-fonts/source-serif) via Fontsource | SIL Open Font License 1.1 |

### chess.js

```
Copyright (c) 2025, Jeff Hlywa (jhlywa@gmail.com)
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice,
   this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
```
