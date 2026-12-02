import assert from 'node:assert/strict';
import test from 'node:test';
import { extrairComponentesEndereco, resultadoCorrespondeAoEndereco, buscarCoordenadas, selecionarImovelMapbox } from '../src/geoUtils.js';
import { selecionarEnderecoGoogle } from '../src/services/googleAddressLookup.js';
const pedido = 'Cond. Positano Rua Veneza 390 passa vinte palhoça';
const leParque = 'R Najla Carone Guedert 821 Pagani - palhoça';

test('separa condomínio, rua e número no texto real do pedido', () => {
    const { rua, numero, cidade } = extrairComponentesEndereco(pedido);
    assert.equal(rua, 'Rua Veneza');
    assert.equal(numero, '390');
    assert.equal(cidade, 'Palhoça');
    const destino = extrairComponentesEndereco(leParque);
    assert.equal(destino.rua, 'Rua Najla Carone Goedert');
    assert.equal(destino.numero, '821');
    assert.equal(destino.bairro, 'Pagani');
    assert.equal(extrairComponentesEndereco('Rua 7 de Setembro, 821, Palhoça').rua, 'Rua 7 de Setembro');
    assert.equal(extrairComponentesEndereco('Rua 7, 821, Palhoça').rua, 'Rua 7');

    // Garante que "Bloco A, Sala 801" seja limpo sem amputar o sobrenome "Blum" da rua
    const emilio = extrairComponentesEndereco('R. Emílio Blum, 131 - Bloco A, Sala 801 - Centro, Florianópolis - SC, 88020-010');
    assert.equal(emilio.rua, 'Rua Emílio Blum');
    assert.equal(emilio.numero, '131');
    assert.equal(emilio.cidade, 'Florianópolis');
});

test('rejeita outro logradouro, outro número, outra cidade e centro da rua', () => {
    for (const resultado of [
        'Rua Geraldo Jansem, 580, Ponte do Imaruim, Palhoça',
        'Rua Geraldo Jansem, 390, Palhoça',
        'Rua Veneza, 39, Palhoça',
        'Rua Veneza, Palhoça',
        'Rua Veneza, Passa 390, Palhoça',
        'Rua Veneza, 390, São José',
    ]) assert.equal(resultadoCorrespondeAoEndereco(pedido, resultado), false, resultado);
    assert.equal(resultadoCorrespondeAoEndereco(pedido, 'Rua Veneza, 390, Passa Vinte, Palhoça'), true);
    assert.equal(resultadoCorrespondeAoEndereco(pedido, '390 Rua Veneza, Palhoça'), true);
});

test('modo nível de rua aceita rua sem número, mas nunca outro número, rua ou cidade', () => {
    const opcoes = { exigirNumero: false };
    assert.equal(resultadoCorrespondeAoEndereco(pedido, 'Rua Veneza, Passa Vinte, Palhoça', {}, opcoes), true);
    assert.equal(resultadoCorrespondeAoEndereco(pedido, 'Rua Veneza, Palhoça', { road: 'Rua Veneza', house_number: '39' }, opcoes), false);
    assert.equal(resultadoCorrespondeAoEndereco(pedido, 'Rua Geraldo Jansem, Palhoça', {}, opcoes), false);
    assert.equal(resultadoCorrespondeAoEndereco(pedido, 'Rua Veneza, São José', {}, opcoes), false);
});

test('endereço conserva o CEP e usa o município do endereço mesmo quando a rua tem nome de cidade', () => {
    const endereco = 'Rua São José, 210, Centro, Palhoça, SC, 88130-000';
    const componentes = extrairComponentesEndereco(endereco);
    assert.equal(componentes.cidade, 'Palhoça');
    assert.equal(componentes.cep, '88130000');
    assert.equal(resultadoCorrespondeAoEndereco(endereco, '', {
        road: 'Rua São José', house_number: '210', city: 'Palhoça', postcode: '88131-100'
    }, { exigirNumeroEstruturado: true }), false);
});

test('Mapbox usa a entrada física e rejeita interpolação, outro número e endereços ambíguos', () => {
    const imovel = {
        feature_type: 'address',
        full_address: 'Rua Najla Carone Goedert, 821, Palhoça',
        context: { address: { address_number: '821', street_name: 'Rua Najla Carone Goedert' }, place: { name: 'Palhoça' } },
        match_code: { address_number: 'matched' },
        coordinates: { latitude: -27.64, longitude: -48.68, accuracy: 'rooftop' }
    };
    const ponto = selecionarImovelMapbox(leParque, [{
        properties: {
            ...imovel,
            coordinates: { ...imovel.coordinates, routable_points: [
                { name: 'default', latitude: -27.64, longitude: -48.681 },
                { name: 'entrance', latitude: -27.6401, longitude: -48.6801 }
            ] }
        }
    }]);
    assert.equal(ponto.lat, -27.6401);
    assert.equal(ponto.entrada, true);
    assert.equal(selecionarImovelMapbox(leParque, [{ properties: {
        ...imovel, coordinates: { ...imovel.coordinates, accuracy: 'interpolated' }
    } }]), null);
    assert.equal(selecionarImovelMapbox(leParque, [{ properties: {
        ...imovel, context: { ...imovel.context, address: { address_number: '822', street_name: 'Rua Najla Carone Goedert' } }
    } }]), null);
    assert.equal(selecionarImovelMapbox(leParque, [{ properties: imovel }, { properties: {
        ...imovel, coordinates: { ...imovel.coordinates, latitude: -27.65 }
    } }]), null);
});

test('aceita o nº 1333 da Avenida Presidente Kennedy em São José com a grafia do cadastro', () => {
    const endereco = 'Av Presidente Kenedy 1333 sala 308 - Campinas São José';
    const { rua, numero, bairro, cidade } = extrairComponentesEndereco(endereco);
    assert.deepEqual({ rua, numero, bairro, cidade }, {
        rua: 'Avenida Presidente Kennedy', numero: '1333', bairro: 'Campinas', cidade: 'São José'
    });

    const imovel = {
        feature_type: 'address',
        full_address: 'Avenida Presidente Kennedy, 1333, Kobrasol, São José',
        context: {
            address: { address_number: '1333', street_name: 'Avenida Presidente Kennedy' },
            street: { name: 'Avenida Presidente Kennedy' },
            place: { name: 'São José' }
        },
        coordinates: { latitude: -27.60, longitude: -48.61, accuracy: 'point' },
        match_code: { address_number: 'matched', confidence: 'exact' }
    };
    assert.equal(selecionarImovelMapbox(endereco, [{ properties: imovel }])?.aproximado, false);
    assert.equal(selecionarImovelMapbox(endereco, [{
        properties: { ...imovel, context: { ...imovel.context, place: { name: 'Palhoça' } } }
    }]), null);
    assert.equal(selecionarImovelMapbox(endereco, [{
        properties: { ...imovel, coordinates: { ...imovel.coordinates, accuracy: 'interpolated' } }
    }]), null);
});

test('Google devolve só o endereço escrito quando o imóvel é confirmado', () => {
    const resultado = {
        formatted_address: 'Rua Veneza, 390, Palhoça - SC, Brasil',
        geometry: { location_type: 'ROOFTOP', location: { lat: -27.65, lng: -48.66 } },
        address_components: [
            { types: ['country'], short_name: 'BR' },
            { types: ['administrative_area_level_1'], short_name: 'SC' },
            { types: ['administrative_area_level_2'], long_name: 'Palhoça' },
            { types: ['route'], long_name: 'Rua Veneza' },
            { types: ['street_number'], long_name: '390' }
        ]
    };
    assert.equal(selecionarEnderecoGoogle(pedido, [resultado]), resultado.formatted_address);
    assert.equal(selecionarEnderecoGoogle(pedido, [{ ...resultado, partial_match: true }]), null);
});

test('busca ignora o ponto incorreto e encontra o imóvel solicitado', async () => {
    const fetchAnterior = globalThis.fetch;
    try {
        globalThis.fetch = async () => new Response(JSON.stringify([
            { lat: '-27.632061', lon: '-48.652295', display_name: 'Rua Geraldo Jansem, 580, Palhoça', address: { road: 'Rua Geraldo Jansem', house_number: '580' } },
            { lat: '-27.64', lon: '-48.68', display_name: 'Rua Veneza, 390, Palhoça', address: { road: 'Rua Veneza', house_number: '390' } },
        ]));
        const result = await buscarCoordenadas(pedido);
        assert.equal(result.display_name, 'Rua Veneza, 390, Palhoça');
        // Coordenadas sintéticas: este teste verifica seleção, não localização real.
        assert.equal(result.lat, -27.64);
        assert.equal(result.aproximado, false);
        const ruaSemNumero = {
            lat: '-27.64',
            lon: '-48.68',
            display_name: 'Rua Najla Carone Goedert, Pagani, Palhoça',
            category: 'highway',
            address: { road: 'Rua Najla Carone Goedert', city: 'Palhoça' }
        };
        globalThis.fetch = async () => Response.json([ruaSemNumero]);
        assert.equal(await buscarCoordenadas(leParque), null);
        const referencia = await buscarCoordenadas(leParque, { incluirReferencia: true });
        assert.equal(referencia.display_name, ruaSemNumero.display_name);
        assert.equal(referencia.aproximado, true);

        const consultas = [];
        globalThis.fetch = async url => {
            consultas.push(url);
            if (url.searchParams.has('street')) {
                return Response.json([{
                    ...ruaSemNumero,
                    category: 'building',
                    display_name: '821, Rua Najla Carone Goedert, Palhoça',
                    address: { ...ruaSemNumero.address, house_number: '821' }
                }]);
            }
            return Response.json([
                ruaSemNumero,
                {
                    ...ruaSemNumero,
                    category: 'building',
                    display_name: '821, Rua Najla Carone Goedert, São José, Palhoça',
                    address: { ...ruaSemNumero.address, house_number: '821', city: 'São José' }
                }
            ]);
        };
        const imovel = await buscarCoordenadas(leParque);
        assert.equal(imovel.aproximado, false);
        assert.equal(imovel.display_name, '821, Rua Najla Carone Goedert, Palhoça');
        assert.equal(consultas.length, 3);
        assert.equal(consultas[2].searchParams.get('street'), '821 Rua Najla Carone Goedert');

        let requisicoes = 0;
        globalThis.fetch = async () => {
            requisicoes++;
            return new Response('', { status: 429 });
        };
        assert.equal(await buscarCoordenadas(pedido), null);
        assert.equal(requisicoes, 1);
    } finally {
        globalThis.fetch = fetchAnterior;
    }
});
