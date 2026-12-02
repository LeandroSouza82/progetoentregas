import { resultadoCorrespondeAoEndereco } from '../geoUtils.js';

const apiKey = import.meta.env?.VITE_GOOGLE_MAPS_API_KEY?.trim();
export const consultaGoogleDisponivel = Boolean(apiKey);
let carregamento;

function carregarGoogleMaps() {
    if (window.google?.maps?.importLibrary) return Promise.resolve(window.google.maps);
    carregamento ??= new Promise((resolve, reject) => {
        const callback = 'v10GoogleMapsCarregado';
        const script = document.createElement('script');
        const url = new URL('https://maps.googleapis.com/maps/api/js');
        url.search = new URLSearchParams({ key: apiKey, loading: 'async', callback, language: 'pt-BR', region: 'BR' });
        const limpar = () => {
            clearTimeout(timeout);
            delete window[callback];
        };
        const falhar = () => {
            limpar();
            script.remove();
            reject(new Error('Falha ao carregar Google Maps'));
        };
        const timeout = setTimeout(falhar, 8000);
        window[callback] = () => {
            limpar();
            resolve(window.google.maps);
        };
        script.src = url.href;
        script.async = true;
        script.onerror = falhar;
        document.head.append(script);
    }).catch(error => {
        carregamento = undefined;
        throw error;
    });
    return carregamento;
}

export function selecionarEnderecoGoogle(endereco, resultados) {
    for (const resultado of resultados) {
        if (resultado.partial_match || resultado.geometry?.location_type !== 'ROOFTOP') continue;
        const componente = tipo => resultado.address_components?.find(item => item.types.includes(tipo));
        if (componente('country')?.short_name !== 'BR' ||
            componente('administrative_area_level_1')?.short_name !== 'SC') continue;
        const confere = resultadoCorrespondeAoEndereco(endereco, resultado.formatted_address, {
            road: componente('route')?.long_name,
            house_number: componente('street_number')?.long_name,
            city: componente('administrative_area_level_2')?.long_name || componente('locality')?.long_name,
            postcode: componente('postal_code')?.long_name
        }, { exigirNumeroEstruturado: true });
        if (confere) return resultado.formatted_address;
    }
    return null;
}

export async function conferirEnderecoGoogle(endereco) {
    if (!consultaGoogleDisponivel) return null;
    const maps = await carregarGoogleMaps();
    const { Geocoder } = await maps.importLibrary('geocoding');
    const { results } = await new Geocoder().geocode({
        address: endereco,
        componentRestrictions: { country: 'BR' },
        region: 'BR',
        fulfillOnZeroResults: true
    });
    return selecionarEnderecoGoogle(endereco, results);
}

export function linkConferenciaGoogle(endereco) {
    const url = new URL('https://www.google.com/maps/search/');
    url.search = new URLSearchParams({ api: '1', query: endereco });
    return url.href;
}
