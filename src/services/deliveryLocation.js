import supabase from '../supabaseClient.js';
import { buscarCoordenadas, coordenadasNaRegiaoDeEntregas } from '../geoUtils.js';

const cacheConfirmadas = new Map();

export async function consultarLocalizacoesConfirmadas(enderecos = []) {
    const valores = [...new Set(enderecos.map(e => String(e || '').trim()).filter(Boolean))];
    if (!valores.length) return new Map();
    const { data, error } = await supabase.rpc('consultar_localizacoes_confirmadas', {
        p_enderecos: valores
    });
    if (error) throw error;
    const resultado = new Map();
    for (const ponto of data || []) {
        if (!coordenadasNaRegiaoDeEntregas(ponto.lat, ponto.lng)) continue;
        resultado.set(ponto.endereco_normalizado, {
            lat: Number(ponto.lat), lng: Number(ponto.lng), aproximado: false,
            confirmado: true, source: ponto.origem
        });
    }
    return resultado;
}

async function chaveNormalizada(endereco) {
    const { data, error } = await supabase.rpc('normalizar_endereco_localizacao', { p_endereco: endereco });
    if (error) throw error;
    return data;
}

export async function localizarDestino(endereco, opcoes = {}) {
    const texto = String(endereco || '').trim();
    if (!texto) return null;
    let cacheKey;
    try { cacheKey = await chaveNormalizada(texto); } catch { cacheKey = texto.toLocaleLowerCase('pt-BR'); }
    if (cacheConfirmadas.has(cacheKey)) return cacheConfirmadas.get(cacheKey);
    try {
        const confirmadas = await consultarLocalizacoesConfirmadas([texto]);
        const confirmada = confirmadas.get(cacheKey);
        if (confirmada) {
            cacheConfirmadas.set(cacheKey, confirmada);
            return confirmada;
        }
    } catch (error) {
        console.warn('Não foi possível consultar a localização confirmada', error);
    }
    const temporaria = await buscarCoordenadas(texto, opcoes);
    return temporaria && coordenadasNaRegiaoDeEntregas(temporaria.lat, temporaria.lng)
        ? { ...temporaria, aproximado: true, confirmado: false, source: 'mapbox-temporario' }
        : null;
}

export async function salvarCoordenadasEntrega(entrega, ponto) {
    if (!ponto || ponto.aproximado || !coordenadasNaRegiaoDeEntregas(ponto.lat, ponto.lng)) {
        throw new Error('Marque e confirme manualmente o ponto no mapa.');
    }
    const { data, error } = await supabase.rpc('salvar_localizacao_confirmada', {
        p_endereco: entrega.endereco,
        p_lat: Number(ponto.lat),
        p_lng: Number(ponto.lng),
        p_origem: 'ajuste_gestor'
    });
    if (error) throw error;
    const chave = await chaveNormalizada(entrega.endereco);
    cacheConfirmadas.set(chave, {
        lat: Number(ponto.lat), lng: Number(ponto.lng), confirmado: true,
        aproximado: false, source: 'ajuste_gestor'
    });
    return { lat: Number(ponto.lat), lng: Number(ponto.lng), confirmado: true, data };
}

// Executa tarefas assíncronas com no máximo `limite` ao mesmo tempo.
async function emParalelo(itens, limite, tarefa) {
    const resultados = new Array(itens.length);
    let proximo = 0;
    const trabalhadores = Array.from({ length: Math.min(limite, itens.length) }, async () => {
        while (proximo < itens.length) {
            const i = proximo++;
            resultados[i] = await tarefa(itens[i], i);
        }
    });
    await Promise.all(trabalhadores);
    return resultados;
}

// Temporárias são somente para a renderização/roteamento em memória; nunca atualizam entregas.
// Antes: uma chamada ao banco + até 2 à Mapbox por entrega, tudo em sequência.
// Agora: normalização em paralelo e no máximo 4 buscas simultâneas na Mapbox.
export async function recuperarCoordenadasEntregas(entregas = []) {
    const atualizadas = new Map();
    const pendentes = entregas.filter(e => !coordenadasNaRegiaoDeEntregas(e.lat, e.lng)
        && String(e.endereco || '').trim());
    if (!pendentes.length) return { atualizadas, falhas: 0 };

    const textos = [...new Set(pendentes.map(e => String(e.endereco).trim()))];
    const [confirmadas, chaves] = await Promise.all([
        consultarLocalizacoesConfirmadas(textos).catch(() => new Map()),
        Promise.all(textos.map(t => chaveNormalizada(t).catch(() => t.toLocaleLowerCase('pt-BR'))))
    ]);
    const chavePorTexto = new Map(textos.map((t, i) => [t, chaves[i]]));

    const semConfirmada = textos.filter(t => !confirmadas.has(chavePorTexto.get(t)));
    const temporarias = new Map();
    await emParalelo(semConfirmada, 4, async (texto) => {
        const ponto = await buscarCoordenadas(texto, { somenteMapbox: true });
        if (ponto && coordenadasNaRegiaoDeEntregas(ponto.lat, ponto.lng)) {
            temporarias.set(chavePorTexto.get(texto), {
                lat: Number(ponto.lat), lng: Number(ponto.lng),
                aproximado: true, confirmado: false, source: 'mapbox-temporario'
            });
        }
    });

    for (const entrega of pendentes) {
        const chave = chavePorTexto.get(String(entrega.endereco).trim());
        const ponto = confirmadas.get(chave) || temporarias.get(chave);
        if (ponto) atualizadas.set(entrega.id, ponto);
    }
    return { atualizadas, falhas: 0 };
}
