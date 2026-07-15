const fs = require('fs');
let css = fs.readFileSync('frontend/web/src/app/globals.css', 'utf8');
const searchString = 'content: "鎺掑簭锛氭渶杩戞洿鏂?;';
if (css.includes(searchString)) {
  css = css.replace(searchString, 'content: "排序：最近更新";');
} else {
  // If we can't find it directly, try to find the class
  css = css.replace(/\.fm-filter-row::before\s*\{[^}]*content:[^;]+;/g, '.fm-filter-row::before { content: "排序：最近更新";');
}
fs.writeFileSync('frontend/web/src/app/globals.css', css, 'utf8');
