"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeParseMode = normalizeParseMode;
function normalizeParseMode(input) {
    return input === "exact" ? "exact" : "default";
}
