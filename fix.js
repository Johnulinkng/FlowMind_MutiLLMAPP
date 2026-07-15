const fs = require('fs');
let css = fs.readFileSync('frontend/web/src/app/globals.css', 'utf8');
css = css.replace(/\.fm-filter-row::before \{\s*content: "[^"]*";/, '.fm-filter-row::before {\n  content: "排序：最近更新";');
fs.writeFileSync('frontend/web/src/app/globals.css', css, 'utf8');
