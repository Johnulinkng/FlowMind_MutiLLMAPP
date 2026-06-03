"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SkillsMiddleware = exports.SummarizationMiddleware = exports.SubAgentMiddleware = exports.TodoListMiddleware = exports.FilesystemMiddleware = void 0;
// Re-export FilesystemMiddleware from its dedicated module for convenience
var filesystem_1 = require("./filesystem");
Object.defineProperty(exports, "FilesystemMiddleware", { enumerable: true, get: function () { return filesystem_1.FilesystemMiddleware; } });
class TodoListMiddleware {
    name = "TodoListMiddleware";
    async preProcess(_context, input) {
        return input;
    }
}
exports.TodoListMiddleware = TodoListMiddleware;
class SubAgentMiddleware {
    name = "SubAgentMiddleware";
    async postProcess(_context, output) {
        return output;
    }
}
exports.SubAgentMiddleware = SubAgentMiddleware;
class SummarizationMiddleware {
    name = "SummarizationMiddleware";
    async postProcess(_context, output) {
        return output;
    }
}
exports.SummarizationMiddleware = SummarizationMiddleware;
class SkillsMiddleware {
    name = "SkillsMiddleware";
    async preProcess(_context, input) {
        return input;
    }
}
exports.SkillsMiddleware = SkillsMiddleware;
