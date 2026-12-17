import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDriverEvent, driverIsOnline, observeDriverPresence } from '../src/services/driverPresence.js';

const NOW = Date.parse('2026-12-17T18:42:56Z');
const row = (fields = {}) => ({
    id: 'motorista-1', nome: 'Motorista teste', aprovado: true, esta_online: true,
    ultimo_sinal: '2026-12-17T18:42:51Z', ultima_atualizacao: '2026-12-17T18:35:00Z',
    lat: null, lng: null, ...fields
});
const nextTurn = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    return { promise, resolve };
};
function fakeClient(responses) {
    let eventHandler, subscriptionHandler, authHandler;
    let called = 0;
    let removed = 0;
    let unsubscribed = false;
    const channel = {
        on(_event, filter, handler) {
            assert.deepEqual(filter, { event: '*', schema: 'public', table: 'motoristas' });
            eventHandler = handler;
            return this;
        },
        subscribe(handler) { subscriptionHandler = handler; return this; }
    };
    return {
        client: {
            from(table) {
                assert.equal(table, 'motoristas');
                return { select(fields) {
                    assert.ok(fields.includes('ultimo_sinal'));
                    assert.ok(!fields.includes('senha'));
                    const response = responses[Math.min(called++, responses.length - 1)];
                    return Promise.resolve(response);
                } };
            },
            channel: () => channel,
            removeChannel: () => { removed++; },
            auth: { onAuthStateChange(handler) {
                authHandler = handler;
                return { data: { subscription: { unsubscribe() { unsubscribed = true; } } } };
            } }
        },
        event: payload => eventHandler(payload),
        reconnect: () => subscriptionHandler('SUBSCRIBED'),
        auth: (event, session) => authHandler(event, session),
        stats: () => ({ called, removed, unsubscribed })
    };
}

test('sinal recente do NewV10 prevalece sobre timestamp antigo de GPS e independe de coordenadas', () => {
    assert.equal(driverIsOnline(row(), NOW), true);
    assert.equal(driverIsOnline(row({ lat: null, lng: null }), NOW), true);
});

test('offline explícito, cadastro não aprovado, sinal vencido e timestamp ausente não aparecem online', () => {
    for (const fields of [
        { esta_online: false },
        { aprovado: false },
        { ultimo_sinal: '2026-12-17T18:39:00Z' },
        { ultimo_sinal: null, ultima_atualizacao: null }
    ]) assert.equal(driverIsOnline(row(fields), NOW), false);
    assert.equal(driverIsOnline(row({ ultimo_sinal: null, ultima_atualizacao: '2026-12-17T18:42:51Z' }), NOW), true);
});

test('updates de presença sem GPS, inserções e exclusões são reconciliados pelo id', () => {
    let fleet = applyDriverEvent([], { eventType: 'INSERT', new: row({ senha: 'nao-expor' }) });
    assert.equal(fleet.length, 1);
    assert.equal(fleet[0].senha, undefined);
    fleet = applyDriverEvent(fleet, { eventType: 'UPDATE', new: row({ esta_online: false }) });
    assert.equal(fleet[0].esta_online, false);
    assert.equal(fleet.length, 1);
    assert.deepEqual(applyDriverEvent(fleet, { eventType: 'DELETE', old: { id: 'motorista-1' } }), []);
});

test('carrega motorista online logo na abertura sem depender de nenhum evento Realtime', async () => {
    const mock = fakeClient([{ data: [row(), row({ id: 'offline', esta_online: false })], error: null }]);
    let fleet = [];
    const stop = observeDriverPresence(mock.client, rows => { fleet = rows; });
    try {
        await nextTurn();
        assert.equal(fleet.length, 2);
        assert.equal(fleet.filter(d => driverIsOnline(d, NOW)).length, 1);
    } finally { stop(); }
    assert.equal(mock.stats().removed, 1);
    assert.equal(mock.stats().unsubscribed, true);
});

test('snapshot pendente não reverte desligamento recebido pelo Realtime', async () => {
    const response = deferred();
    const mock = fakeClient([response.promise]);
    let fleet = [];
    const stop = observeDriverPresence(mock.client, rows => { fleet = rows; });
    try {
        mock.event({ eventType: 'UPDATE', new: row({ esta_online: false }) });
        response.resolve({ data: [row()], error: null });
        await nextTurn();
        assert.equal(fleet[0].esta_online, false);
    } finally { stop(); }
});

test('reconexão recupera alterações perdidas sem duplicar motoristas', async () => {
    const mock = fakeClient([{ data: [row({ esta_online: false })] }, { data: [row()] }]);
    let fleet = [];
    const stop = observeDriverPresence(mock.client, rows => { fleet = rows; });
    try {
        await nextTurn();
        assert.equal(fleet[0].esta_online, false);
        mock.reconnect();
        await nextTurn();
        assert.equal(fleet.length, 1);
        assert.equal(fleet[0].esta_online, true);
    } finally { stop(); }
});

test('se o Realtime não entregar eventos, a consulta periódica recupera a presença', async () => {
    const mock = fakeClient([{ data: [row({ esta_online: false })] }, { data: [row()] }]);
    let fleet = [];
    const stop = observeDriverPresence(mock.client, rows => { fleet = rows; }, { pollMs: 10 });
    try {
        await nextTurn();
        assert.equal(fleet[0].esta_online, false);
        await new Promise(resolve => setTimeout(resolve, 35));
        assert.equal(fleet[0].esta_online, true);
        assert.ok(mock.stats().called >= 2);
    } finally { stop(); }
});

test('erro de leitura não substitui dados por lista vazia e o próximo refresh recupera', async () => {
    const mock = fakeClient([{ data: [row()] }, { error: new Error('rede') }, { data: [row({ esta_online: false })] }]);
    let fleet = [], errors = 0;
    const stop = observeDriverPresence(mock.client, rows => { fleet = rows; }, { onError: () => errors++ });
    try {
        await nextTurn();
        mock.reconnect(); await nextTurn();
        assert.equal(errors, 1);
        assert.equal(fleet.length, 1);
        mock.reconnect(); await nextTurn();
        assert.equal(fleet[0].esta_online, false);
    } finally { stop(); }
});

test('troca de sessão cancela snapshot da sessão anterior e logout limpa a frota', async () => {
    const response = deferred();
    const mock = fakeClient([response.promise, { data: [row({ id: 'novo-usuario' })] }]);
    let fleet = [];
    const stop = observeDriverPresence(mock.client, rows => { fleet = rows; });
    try {
        mock.auth('SIGNED_IN', { user: { id: 'novo-usuario' } });
        response.resolve({ data: [row({ id: 'usuario-anterior' })] });
        await new Promise(resolve => setTimeout(resolve, 15));
        assert.deepEqual(fleet.map(m => m.id), ['novo-usuario']);
        mock.auth('SIGNED_OUT', null);
        mock.event({ eventType: 'UPDATE', new: row({ id: 'novo-usuario' }) });
        await new Promise(resolve => setTimeout(resolve, 15));
        assert.deepEqual(fleet, []);
    } finally { stop(); }
});
