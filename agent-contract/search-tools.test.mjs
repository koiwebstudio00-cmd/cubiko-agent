import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { queryToolParameters, imageDescription, IMAGE_EXPRESSION, IMAGE_PROMPT, SEARCH_MEMORY_RULES,
  SOCIAL_IMAGE_CLARIFICATION, STREET_IMAGE_CLARIFICATION } from './search-tools.mjs';
import { SUMMARY_NORMALIZER_CODE } from './summary-tools.mjs';

const contracts = JSON.parse(readFileSync(new URL('./tools.json', import.meta.url))).tools;
const workflow = JSON.parse(readFileSync(new URL('../n8n/lamelas-agente-zernio.json', import.meta.url)));
const node = (name) => workflow.nodes.find((item) => item.name === name);

test('all search filters are wired from the contract with optional defaults', () => {
  const contract = contracts.find((item) => item.name === 'buscar_propiedades');
  const params = queryToolParameters(contract, 'https://api.example.test');
  assert.equal(params.queryParameters.parameters.length, Object.keys(contract.parameters.properties).length);
  for (const param of params.queryParameters.parameters) {
    const evaluate = new Function('$fromAI', `return ${param.value.slice(3, -2)};`);
    assert.equal(evaluate((_name, _description, _type, fallback) => fallback), param.name === 'limit' ? '5' : '');
  }
  for (const name of ['moneda', 'mascotas', 'amoblado', 'zonas', 'excluir_ids', 'excluir_slugs', 'dormitorios_max', 'ambientes_exactos', 'sort', 'limit']) {
    assert.ok(params.queryParameters.parameters.some((param) => param.name === name));
  }
  assert.ok(!params.queryParameters.parameters.some((param) => ['estado', 'page'].includes(param.name)));
});

test('identity reference is required and has a static URL', () => {
  const params = queryToolParameters(contracts.find((item) => item.name === 'identificar_propiedad'), 'https://api.example.test');
  assert.equal(params.url, 'https://api.example.test/v1/agent/properties/identify');
  const evaluate = new Function('$fromAI', `return ${params.queryParameters.parameters[0].value.slice(3, -2)};`);
  evaluate((...args) => { assert.equal(args.length, 3); assert.equal(args[0], 'referencia'); });
});

test('Zernio has four tools attached to Sofi and current search definitions', () => {
  for (const contract of contracts) {
    assert.ok(node(contract.name));
    assert.equal(node(contract.name).parameters.toolDescription, contract.description);
    assert.ok(workflow.connections[contract.name].ai_tool[0].some((edge) => edge.node === 'Sofi'));
    if (contract.http.params_en === 'query') {
      assert.deepEqual(node(contract.name).parameters, queryToolParameters(contract, 'https://api.inmobiliarialyc.com.ar'));
    }
  }
  assert.ok(node('Sofi').parameters.options.systemMessage.includes('catalogo_propiedades'));
  assert.ok(node('Sofi').parameters.options.systemMessage.includes('tipo=monoambiente'));
  assert.ok(!node('Sofi').parameters.options.systemMessage.includes('**monoambiente** → `tipo=departamento`'));
});

test('image extraction accepts known text shapes and fails explicitly on unknown output', () => {
  const structured = JSON.stringify({ tipo_imagen: 'captura_red_social', red_social: 'Instagram',
    texto_visible: ['Muñecas 660'], referencias_propiedad: ['Muñecas 660'], informacion_suficiente: true,
    motivo: 'Dirección visible' });
  for (const payload of [{ content: structured }, { content: [{ type: 'text', text: structured }] },
    { choices: [{ message: { content: structured } }] }, { output: [{ content: [{ type: 'output_text', text: structured }] }] }]) {
    assert.ok(imageDescription(payload).includes('Muñecas 660'));
    assert.ok(imageDescription(payload).includes('captura_red_social'));
    assert.ok(imageDescription(payload).includes('"informacion_suficiente":true'));
  }
  for (const payload of [{}, { content: {} }, { content: 'undefined' }, { output: [] }]) {
    assert.ok(imageDescription(payload).includes('No se pudo leer la imagen'));
    assert.ok(!imageDescription(payload).includes('undefined'));
  }
  const evaluate = new Function('$json', `return ${IMAGE_EXPRESSION.slice(3, -2)};`);
  assert.equal(evaluate({ content: 'Texto visible' }), imageDescription({ content: 'Texto visible' }));
  assert.equal(node('analizar_imagen').parameters.text, IMAGE_PROMPT);
  assert.equal(node('msg_imagen').parameters.assignments.assignments[0].value, IMAGE_EXPRESSION);
  assert.ok(IMAGE_PROMPT.includes('captura_red_social'));
  assert.ok(IMAGE_PROMPT.includes('foto_calle'));
});

test('Sofi uses the exact clarification messages for unidentified social and street images', () => {
  const prompt = readFileSync(new URL('./system-prompt.md', import.meta.url), 'utf8');
  for (const message of [SOCIAL_IMAGE_CLARIFICATION, STREET_IMAGE_CLARIFICATION]) {
    assert.ok(prompt.includes(`"${message}"`));
  }
  assert.ok(prompt.includes('Ese texto prevalece'));
  assert.ok(prompt.includes('informacion_suficiente=true'));
});

test('summary keeps rejection evidence and includes outgoing messages of the current turn', () => {
  assert.ok(node('Resumen').parameters.options.systemMessage.endsWith(SEARCH_MEMORY_RULES));
  assert.ok(node('Resumen').parameters.text.includes("$('fin_envio').first().json.mensajes"));
  assert.equal(node('limpiar_nulls').parameters.jsCode, SUMMARY_NORMALIZER_CODE);
  const summaryCondition = node('toca_resumen?').parameters.conditions.conditions[0];
  assert.ok(summaryCondition.leftValue.includes('mensajes_desde_resumen'));
  assert.ok(summaryCondition.leftValue.includes("json.resumen"));
  assert.deepEqual(summaryCondition.operator, { type: 'boolean', operation: 'true', singleValue: true });
});

test('Zernio routes only supported media to OpenAI and transcribes in Spanish', () => {
  assert.equal(node('transcribir').parameters.options.language, 'es');
  assert.equal(workflow.connections['tiene_media?'].main[0][0].node, 'media_soportado?');
  assert.equal(workflow.connections['media_soportado?'].main[0][0].node, 'descargar_media');
  assert.equal(workflow.connections['media_soportado?'].main[1][0].node, 'msg_media_no_soportado');
  assert.equal(workflow.connections['es_audio?'].main[0][0].node, 'transcribir');
  assert.equal(workflow.connections['es_audio?'].main[1][0].node, 'es_imagen?');
  assert.equal(workflow.connections['es_imagen?'].main[0][0].node, 'analizar_imagen');
  assert.equal(workflow.connections['es_imagen?'].main[1][0].node, 'msg_media_no_soportado');
  assert.equal(workflow.connections.msg_media_no_soportado.main[0][0].node, 'unir_mensajes');
  assert.ok(node('registrar_entrante').parameters.jsonBody.includes('"documento"'));
});

test('legacy generator also wires identity and current search without rewriting artifacts', () => {
  const generated = JSON.parse(execFileSync(process.execPath, [new URL('./build-n8n.mjs', import.meta.url).pathname, '--stdout'], { encoding: 'utf8' }));
  assert.ok(generated.nodes.some((item) => item.name === 'identificar_propiedad'));
  assert.equal(generated.connections.identificar_propiedad.ai_tool[0][0].node, 'Sofi');
  assert.deepEqual(generated.nodes.find((item) => item.name === 'buscar_propiedades').parameters, node('buscar_propiedades').parameters);
  assert.equal(generated.nodes.find((item) => item.name === 'ver_propiedad').parameters.toolDescription, node('ver_propiedad').parameters.toolDescription);
});

// These are contract/drift checks, not an evaluation of model responses.
test('stage 2 prompt contains qualification, reference and closing rules without old broad-search guidance', () => {
  const prompt = readFileSync(new URL('./system-prompt.md', import.meta.url), 'utf8');
  for (const section of ['## Aclarar antes de recomendar', '## Resolver referencias cortas', '## Cierre sin insistencia']) {
    assert.ok(prompt.includes(section));
    assert.ok(node('Sofi').parameters.options.systemMessage.includes(section));
  }
  for (const rule of ['No muestres propiedades todavía', 'no repitas esa pregunta',
    'dormitorios_min=1', 'dormitorios_max=1', 'zonas=Barrio Norte,Centro',
    'no a Rondeau 398 mencionada antes', 'No elijas la primera ni la última por defecto',
    'No las califiques como "bajas", "altas" o "moderadas" por tu cuenta',
    'sin iniciar otro catálogo', 'Una propiedad puntual o una derivación no requieren completar estos datos']) {
    assert.ok(prompt.includes(rule), rule);
  }
  assert.ok(!prompt.includes('Empezá **amplio**'));
  assert.ok(!prompt.includes('Mostrá dos o tres, no más'));
});

test('stage 2 summary tracks a pending reference in existing fields without inferring choices', () => {
  for (const rule of ['última pregunta pendiente', 'retira esa marca de pendiente',
    'falta elegir', 'Cambiar dormitorios no borra una zona', 'No agregues campos nuevos al JSON']) {
    assert.ok(SEARCH_MEMORY_RULES.includes(rule), rule);
  }
});
