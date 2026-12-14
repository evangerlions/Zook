"""Generate additive session models from the canonical session schema.

Emits the `// BEGIN GENERATED PLANNING SESSION` … `// END GENERATED PLANNING
SESSION` block for both native contract clients (Swift / Kotlin). The block
contains:

- the hand-written `PlanningScalar` / `PlanningValue` pair (a `oneOf` string or
  integer value, so it cannot be derived mechanically), and
- `PlanningSession` plus the models reachable from it (horizon, routine,
  routine schedule and templates, mode recommendation, existing-plan review).

Field typing follows the schema: scalars map 1:1, arrays keep their element
type, `$ref` and inline objects become generated models, string enums degrade
to `String`, and anything absent from the object's `required` list becomes
optional with a `= null` default in Kotlin so existing constructor call sites
keep compiling. `context` stays the additive `[String: PlanningValue]` map
every entry decodes into (all context values share the `{value, source}` shape).
"""
from pathlib import Path
import re
import yaml

root = Path(__file__).resolve().parents[1]
schemas = yaml.safe_load((root / 'api-contracts/openapi/lighttick/api.yaml').read_text())['components']['schemas']
schema = schemas['LightTickPlanningSession']

SCALARS = {'string': ('String', 'String'), 'integer': ('Int', 'Int'), 'boolean': ('Bool', 'Boolean')}
HANDWRITTEN = {'LightTickPlanningValue': 'PlanningValue'}


def ref_name(node):
    ref = node.get('$ref', '')
    name = ref.rsplit('/', 1)[-1]
    if ref and not ref.startswith('#/'):
        raise SystemExit(f'cross-file $ref 未支持: {ref}')
    return name


def is_optional(node, required):
    t = node.get('type')
    return 'null' in t if isinstance(t, list) else bool(node.get('nullable')) or node.get('name_hint_optional')


def pascal(name):
    return ''.join(part[:1].upper() + part[1:] for part in name.split('_'))


def drop_plural(name):
    return name[:-1] if name.endswith('s') and not name.endswith('ss') else name


def type_of(node, required, hint, models):
    """Return (swift, kotlin) type strings, registering generated models as needed."""
    if '$ref' in node:
        target = ref_name(node)
        if target in HANDWRITTEN:
            t = HANDWRITTEN[target]
            return t, t
        resolved = schemas.get(target)
        if resolved is None:
            raise SystemExit(f'未知 $ref 目标: {target}')
        base = resolved.get('type')
        if isinstance(base, list):
            base = [x for x in base if x != 'null'][0]
        if base == 'object' and 'properties' in resolved:
            name = target[len('LightTick'):] if target.startswith('LightTick') else target
            emit_model(target, name, resolved, models)
            return name, name
        scalar = SCALARS.get(base)
        if scalar:
            return scalar  # string enums and id strings degrade to String
        raise SystemExit(f'未支持的 $ref 目标形状: {target}')
    t = node.get('type')
    nullable = False
    if isinstance(t, list):
        nullable = 'null' in t
        t = [x for x in t if x != 'null'][0]
    if t == 'array':
        item = node.get('items') or {}
        nested_hint = hint + 'Item'
        item_swift, item_kt = type_of(item, item.get('required') or [], nested_hint, models)
        return f'[{item_swift}]', f'List<{item_kt}>'
    if t == 'object':
        name = emit_model(None, hint, node, models)
        return name, name
    scalar = SCALARS.get(t)
    if scalar is None:
        raise SystemExit(f'未支持的字段类型: {t}')
    return scalar


def emit_model(schema_name, name, node, models):
    if name not in models:
        models[name] = None  # reserve before recursing to break cycles
        models[name] = build_model(name, node, models)
    return name


def build_model(name, node, models):
    required = node.get('required') or []
    fields = []
    for field, prop in (node.get('properties') or {}).items():
        hint = name + pascal(field)
        if prop.get('type') == 'array' and isinstance(prop.get('items'), dict) \
                and (prop['items'].get('type') == 'object' or '$ref' in prop['items'] and schemas.get(ref_name(prop['items']), {}).get('type') == 'object'):
            item = prop['items']
            if '$ref' in item:
                item_swift, item_kt = type_of(item, item.get('required') or [], drop_plural(hint), models)
            else:
                item_name = emit_model(None, drop_plural(hint), item, models)
                item_swift, item_kt = item_name, item_name
            swift_t, kotlin_t = f'[{item_swift}]', f'List<{item_kt}>'
        else:
            swift_t, kotlin_t = type_of(prop, required, hint, models)
        optional = is_optional(prop, required) or field not in required
        fields.append((field, swift_t, kotlin_t, optional))
    return fields


def render(models, order):
    swift, kt = [], []
    for name in order:
        fields = models[name]
        swift.append(f'public struct {name}: Codable, Equatable, Sendable {{')
        for field, swift_t, _, optional in fields:
            swift.append(f'    public let {field}: {swift_t}' + ('?' if optional else ''))
        swift.append('}')
        params = [f'    val {field}: {kotlin_t}' + ('?' if optional else '') + (' = null' if optional else '') + ','
                  for field, _, kotlin_t, optional in fields]
        kt.append(f'data class {name}(')
        kt.extend(params)
        kt.append(')')
    return swift, kt


model_registry: dict = {}
session_fields = []
for name, prop in schema['properties'].items():
    if name == 'context':
        session_fields.append((name, '[String: PlanningValue]', 'Map<String, PlanningValue>', False))
        continue
    hint = 'PlanningSession' + pascal(name)
    if prop.get('type') == 'array' and isinstance(prop.get('items'), dict) \
            and (prop['items'].get('type') == 'object' or '$ref' in prop['items'] and schemas.get(ref_name(prop['items']), {}).get('type') == 'object'):
        item = prop['items']
        item_name = ref_name(item) if '$ref' in item else drop_plural(hint)
        if '$ref' in item:
            item_swift, item_kt = type_of(item, item.get('required') or [], drop_plural(hint), model_registry)
        else:
            item_name = emit_model(None, drop_plural(hint), item, model_registry)
            item_swift, item_kt = item_name, item_name
        swift_t, kotlin_t = f'[{item_swift}]', f'List<{item_kt}>'
    else:
        swift_t, kotlin_t = type_of(prop, schema.get('required') or [], hint, model_registry)
    required = schema.get('required') or []
    optional = is_optional(prop, required) or name not in required
    session_fields.append((name, swift_t, kotlin_t, optional))

# dependencies first, session last
model_order = list(model_registry)
model_registry['PlanningSession'] = session_fields

swift_block, kt_block = render(model_registry, model_order + ['PlanningSession'])

swift = ['// BEGIN GENERATED PLANNING SESSION', """
public enum PlanningScalar: Codable, Equatable, Sendable {
    case text(String), minutes(Int)
    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let n = try? c.decode(Int.self) { self = .minutes(n) } else { self = .text(try c.decode(String.self)) }
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self { case .text(let s): try c.encode(s); case .minutes(let n): try c.encode(n) }
    }
    public var display: String { switch self { case .text(let s): s; case .minutes(let n): String(n) } }
}
public struct PlanningValue: Codable, Equatable, Sendable {
    public let value: PlanningScalar
    public let source: String
    public let source_message_id: String?
}
"""] + swift_block + ['// END GENERATED PLANNING SESSION']

kt = ['// BEGIN GENERATED PLANNING SESSION', """
sealed interface PlanningScalar {
    data class Text(val value: String): PlanningScalar
    data class Minutes(val value: Int): PlanningScalar
}
data class PlanningValue(val value: PlanningScalar, val source: String, val source_message_id: String? = null)
"""] + kt_block + ['// END GENERATED PLANNING SESSION']

for path, lines in [('api-contracts/clients/lighttick/swift/Sources/LightTickContracts/LightTickContracts.swift', swift),
                    ('api-contracts/clients/lighttick/kotlin/src/main/kotlin/lighttick/contracts/LightTickContracts.kt', kt)]:
    p = root / path
    s = p.read_text()
    s = re.sub(r'\n// BEGIN GENERATED PLANNING SESSION.*// END GENERATED PLANNING SESSION\n?', '', s, flags=re.S)
    p.write_text(s.rstrip() + '\n\n' + '\n'.join(lines) + '\n')
    print(f'updated {path}')
