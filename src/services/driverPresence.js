// A presença vem do Supabase, não do GPS nem da chegada de um evento Realtime.
export const PRESENCE_MAX_AGE_MS = 120_000;
export const PRESENCE_POLL_MS = 30_000;
let observerSequence = 0;
const FIELDS = 'id,nome,sobrenome,telefone,email,placa_veiculo,status,lat,lng,heading,ultimo_sinal,ultima_atualizacao,esta_online,acesso,aprovado,avatar_path,codigo_v10';

function timestamp(value) {
    if (!value) return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
}

export function driverIsOnline(driver, now = Date.now()) {
    if (!driver || driver.esta_online !== true || driver.aprovado !== true) return false;
    const last = timestamp(driver.ultimo_sinal) ?? timestamp(driver.ultima_atualizacao);
    return last !== null && now - last <= PRESENCE_MAX_AGE_MS && last - now <= 60_000;
}

function coord(value) {
    if (value == null || String(value).trim() === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function normalize(row) {
    const safe = Object.fromEntries(FIELDS.split(',').filter(key => key in row).map(key => [key, row[key]]));
    return { ...safe, lat: coord(safe.lat), lng: coord(safe.lng) };
}

export function applyDriverEvent(rows, payload) {
    if (payload.eventType === 'DELETE') {
        return rows.filter(row => String(row.id) !== String(payload.old?.id));
    }
    const record = payload.new;
    if (!record?.id) return rows;
    const next = normalize(record);
    const index = rows.findIndex(row => String(row.id) === String(next.id));
    if (index === -1) return [...rows, next];
    return rows.map((row, i) => i === index ? { ...row, ...next } : row);
}

// Snapshot inicial + Realtime + consulta de recuperação, inclusive se o socket
// estiver conectado, mas sem entregar eventos. Nenhuma escrita ou geocodificação.
export function observeDriverPresence(client, onRows, { onError = console.warn, pollMs = PRESENCE_POLL_MS } = {}) {
    let rows = [];
    let stopped = false;
    let inFlight = false;
    let events = [];
    let retry = false;
    let authTimer;
    let authVersion = 0;
    let authUser;
    let channel;

    async function refresh() {
        if (stopped || authUser === null) return;
        if (inFlight) { retry = true; return; }
        inFlight = true;
        const version = authVersion;
        events = [];
        try {
            const { data, error } = await client.from('motoristas').select(FIELDS);
            if (error) throw error;
            if (stopped || version !== authVersion) return;
            // Eventos recebidos depois do início da consulta não podem ser revertidos.
            rows = events.reduce(applyDriverEvent, (data || []).map(normalize));
            onRows(rows);
        } catch (error) {
            if (!stopped && version === authVersion) onError(error);
        } finally {
            inFlight = false;
            events = [];
            if (retry && !stopped) {
                retry = false;
                void refresh();
            }
        }
    }

    const handleEvent = payload => {
        if (stopped || authUser === null) return;
        if (inFlight) events.push(payload);
        rows = applyDriverEvent(rows, payload);
        onRows(rows);
    };

    try {
        if (typeof client.channel === 'function') {
            channel = client.channel(`rastreio-v10-${++observerSequence}`)
                .on('postgres_changes', { event: '*', schema: 'public', table: 'motoristas' }, handleEvent)
                .subscribe(status => {
                    if (status === 'SUBSCRIBED') void refresh();
                });
        }
    } catch (error) {
        onError(error); // a consulta periódica continua disponível
    }
    const auth = client.auth?.onAuthStateChange?.((event, session) => {
        if (stopped) return;
        const nextUser = session?.user?.id ?? null;
        if (authUser !== nextUser) {
            authVersion++;
            rows = [];
            onRows(rows);
        }
        authUser = nextUser;
        // Não iniciar consultas dentro do callback interno do Supabase Auth.
        clearTimeout(authTimer);
        authTimer = setTimeout(() => void refresh(), 0);
    });
    void refresh();
    const timer = setInterval(() => void refresh(), pollMs);
    return () => {
        stopped = true;
        clearInterval(timer);
        clearTimeout(authTimer);
        auth?.data?.subscription?.unsubscribe();
        if (channel) void client.removeChannel(channel);
    };
}
