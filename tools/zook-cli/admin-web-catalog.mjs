import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const methods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);
const requests = new Set(["requestJson", "requestBlob", "requestJsonWithTimeout"]);

function visit(node, callback) {
  callback(node);
  ts.forEachChild(node, child => visit(child, callback));
}

function textOf(node, bindings, seen = new Set()) {
  if (!node) return null;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map(({ expression, literal }, index) => {
      const computed = textOf(expression, bindings, seen);
      const name = ts.isCallExpression(expression) && expression.expression.getText() === "encodeURIComponent"
        ? expression.arguments[0]?.getText() : expression.getText();
      return (computed ?? `{${/^[\w]+$/.test(name ?? "") ? name : `param${index + 1}`}}`) + literal.text;
    }).join("");
  }
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "adminPath") {
    const path = textOf(node.arguments[0], bindings, seen);
    return path?.startsWith("/") ? "/api/v1/admin" + path : null;
  }
  if (ts.isIdentifier(node) && !seen.has(node.text)) {
    return textOf(bindings.get(node.text), bindings, new Set([...seen, node.text]));
  }
  return null;
}

export function collectAdminWeb(repo, add) {
  const root = join(repo, "apps/admin-web/app");
  const files = readdirSync(root, { recursive: true }).filter(path => /\.tsx?$/.test(path));
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(join(root, file), "utf8"), ts.ScriptTarget.Latest, true);
    const bindings = new Map();
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) bindings.set(declaration.name.text, declaration.initializer);
      }
    }
    visit(source, node => {
      if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || !requests.has(node.expression.text)) return;
      const path = textOf(node.arguments[0], bindings)?.split("?")[0].replace(/\{suffix\}$/, "");
      if (!path || !/^\/api\/v1\/admin\/[\w/{}.-]+$/.test(path)) return;
      const options = node.arguments[1];
      const definition = options && ts.isObjectLiteralExpression(options)
        ? options.properties.find(property => ts.isPropertyAssignment(property) && property.name.getText() === "method") : undefined;
      const method = definition ? textOf(definition.initializer, bindings) : "GET";
      if (methods.has(method)) add(method, path, "Admin web · " + file);
    });
  }
}
