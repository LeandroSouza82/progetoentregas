import { useEffect, useState } from 'react';
import { extrairComponentesEndereco } from '../geoUtils.js';
import { conferirEnderecoGoogle, consultaGoogleDisponivel, linkConferenciaGoogle } from '../services/googleAddressLookup.js';

export default function ConferenciaEndereco({ endereco, cor }) {
    const texto = endereco.trim();
    const completo = texto.length >= 15 && Boolean(extrairComponentesEndereco(texto).numero);
    const [consulta, setConsulta] = useState(null);

    useEffect(() => {
        if (!consultaGoogleDisponivel || !completo) return;
        let ativa = true;
        const timer = setTimeout(async () => {
            try {
                const resultado = await conferirEnderecoGoogle(texto);
                if (ativa) setConsulta({ texto, resultado });
            } catch {
                if (ativa) setConsulta({ texto, indisponivel: true });
            }
        }, 700);
        return () => {
            ativa = false;
            clearTimeout(timer);
        };
    }, [completo, texto]);

    if (!completo) return null;
    const atual = consulta?.texto === texto ? consulta : null;
    return (
        <div style={{ marginTop: 8, color: cor, fontSize: 13 }}>
            <div role="status">
                {atual?.resultado && <><strong>Google Maps</strong> · {atual.resultado}</>}
                {atual?.indisponivel && 'A conferência automática está indisponível.'}
                {atual && !atual.resultado && !atual.indisponivel && 'O Google Maps não confirmou o número deste imóvel.'}
            </div>
            <a href={linkConferenciaGoogle(texto)} target="_blank" rel="noreferrer" style={{ color: 'inherit' }}>
                Conferir no Google Maps
            </a>
        </div>
    );
}
