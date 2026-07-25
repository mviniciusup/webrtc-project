//conexão com a API Websocket
const WSS_URL = ("wss://8pqw1sw7t0.execute-api.sa-east-1.amazonaws.com/production/");
const ws = new WebSocket(WSS_URL);
////////////////

const boxContainer = document.getElementById('peersGrid');
const peerConnections = new Map(); // Chave: peerId, Valor: RTCPeerConnection
const peerRoles = new Map(); // Chave: peerId, Valor: true quando o peer é o host
const iceCandidatesQueue = new Map();
let isHost = false;
let localStream = null;
let isSocketOpen = false;

const iceConfig = {
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
};

ws.onopen = () => {
    console.log("Conexão WebSocket com a AWS estabelecida com sucesso!");
    isSocketOpen = true;
    
    enviarReadySePronto();
};

window.onload = async () => {
    try {
        console.log("Iniciando captura de áudio automática...");
        
        localStream = await navigator.mediaDevices.getUserMedia({
            video: false,
            audio: true
        });
        
        console.log("Microfone local ativado automaticamente.");

        const localCanvas = document.getElementById('wave'); 
        if (localCanvas) {
            startPeerWaveform(localStream, localCanvas);
        }

        enviarReadySePronto();

    } catch (err) {
        console.warn("Erro ao acessar o microfone:", err);
        alert("Por favor, permita o acesso ao microfone para entrar na chamada de voz.");
    }
};

function enviarReadySePronto() {
    if (isSocketOpen && localStream && ws.readyState === WebSocket.OPEN) {
        console.log("Enviando sinal de 'ready' para o servidor...");
        ws.send(JSON.stringify({ type: 'ready' }));
    }
}

ws.onmessage = async (message) => {
    const data = JSON.parse(message.data);
    const { peerId, offer, answer, candidate, type } = data;

    if (type === 'welcome') {
        isHost = data.isHost === true;
        updateLocalPeerCard();
        return;
    }

    if (peerId && typeof data.isHost === 'boolean') {
        peerRoles.set(peerId, data.isHost);
        updateRemotePeerCard(peerId);
    }

    if (type === 'user-joined' && peerId) {
        console.log(`Novo usuário entrou: ${peerId}. Iniciando chamada...`);
        initiateCall(peerId);
    }

    // TRATAMENTO DE DESCONEXÃO RECEBIDO DA AWS
    if ((type === 'user-left' || type === 'user-disconnected') && peerId) {
        console.log(`Usuário desconectou: ${peerId}. Removendo card...`);
        removePeerConnection(peerId);
        return;
    }

    else if (offer) {
        console.log(`Recebido Offer de: ${peerId}`);
        let pc = getOrCreatePeerConnection(peerId); 

        await pc.setRemoteDescription(new RTCSessionDescription(offer));
        
        await processBufferedIceCandidates(peerId, pc);

        const localAnswer = await pc.createAnswer();
        await pc.setLocalDescription(localAnswer);
        
        ws.send(JSON.stringify({ 
            target: peerId, 
            answer: localAnswer 
        }));
    }
    
    else if (answer) {
        console.log(`Recebido Answer de: ${peerId}`);
        let pc = peerConnections.get(peerId);
        if (pc) {
            await pc.setRemoteDescription(new RTCSessionDescription(answer));
            
            await processBufferedIceCandidates(peerId, pc);
        }
    } 

    else if (candidate) {
        let pc = peerConnections.get(peerId);

        if (pc && pc.remoteDescription && pc.remoteDescription.type) {
            try {
                await pc.addIceCandidate(new RTCIceCandidate(candidate));
            } catch (err) {
                console.error("Erro ao adicionar ICE Candidate:", err);
            }
        } else {
            console.log(`Guardando ICE Candidate na fila para o peer: ${peerId}`);
            if (!iceCandidatesQueue.has(peerId)) {
                iceCandidatesQueue.set(peerId, []);
            }
            iceCandidatesQueue.get(peerId).push(candidate);
        }
    }
}

async function processBufferedIceCandidates(peerId, pc) {
    if (iceCandidatesQueue.has(peerId)) {
        const candidates = iceCandidatesQueue.get(peerId);
        console.log(`Processando ${candidates.length} ICE candidates acumulados para: ${peerId}`);
        
        for (const candidate of candidates) {
            try {
                await pc.addIceCandidate(new RTCIceCandidate(candidate));
            } catch (err) {
                console.error("Erro ao processar candidato acumulado:", err);
            }
        }
        
        iceCandidatesQueue.delete(peerId);
    }
}

function updateLocalPeerCard() {
    const localName = document.querySelector('#localPeer .name');
    if (localName) {
        localName.textContent = isHost ? 'Host (você)' : 'Você';
    }
}

function getRemotePeerName(peerId) {
    if (peerRoles.get(peerId) === true) {
        return 'Host';
    }

    return window.peerNames?.[peerId] || `Peer ${peerId.substring(0, 5)}`;
}

function updateRemotePeerCard(peerId) {
    const remoteBox = document.getElementById(`box-${peerId}`);
    
    if (remoteBox) {
        const name = remoteBox.querySelector('.name');
        if (name) {
            name.textContent = getRemotePeerName(peerId);
        }
    }
}

function getOrCreatePeerConnection(peerId) {
    if (peerConnections.has(peerId)) {
        return peerConnections.get(peerId);
    }

    const pc = new RTCPeerConnection(iceConfig);

    if (localStream) {
        localStream.getTracks().forEach(track => {
            pc.addTrack(track, localStream);
        });
    }

    pc.onicecandidate = (event) => {
        if (event.candidate) {
            ws.send(JSON.stringify({
                target: peerId,
                candidate: event.candidate
            }));
        }
    };

    pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === "disconnected" || 
            pc.iceConnectionState === "failed" || 
            pc.iceConnectionState === "closed") {
            console.log(`Conexão de rede perdida com o peer ${peerId}. Removendo...`);
            removePeerConnection(peerId);
        }
    };

    pc.ontrack = (event) => {

    console.log(`Recebendo áudio remoto do peer: ${peerId}`);
    
    let remoteBox = document.getElementById(`box-${peerId}`);
    
    if (!remoteBox) {
        remoteBox = document.createElement('div');
        remoteBox.id = `box-${peerId}`;
        remoteBox.className = 'peer-card'; 
        remoteBox.setAttribute('data-peer-id', peerId);

        const remoteAudioElem = document.createElement('audio');
        remoteAudioElem.id = `audio-${peerId}`;
        remoteAudioElem.autoplay = true;
        remoteAudioElem.srcObject = event.streams[0];
        remoteBox.appendChild(remoteAudioElem);

        const avatarWrapper = document.createElement('div');
        avatarWrapper.className = 'avatar-wrapper';

        const pulseRing1 = document.createElement('div');
        pulseRing1.className = 'pulse-ring';
        const pulseRing2 = document.createElement('div');
        pulseRing2.className = 'pulse-ring delay';
        avatarWrapper.appendChild(pulseRing1);
        avatarWrapper.appendChild(pulseRing2);

        // Imagem do Avatar (Usando o peerId como semente para gerar um robô único)
        const avatarImg = document.createElement('img');
        avatarImg.src = `https://api.dicebear.com/7.x/bottts/svg?seed=${peerId}`;
        avatarImg.alt = "Avatar";
        avatarWrapper.appendChild(avatarImg);

        const audioBox = document.createElement('div');
        audioBox.className = 'audio-box';

        const remoteCanvas = document.createElement('canvas');
        remoteCanvas.className = 'wave';
        remoteCanvas.width = 50;
        remoteCanvas.height = 30;

        audioBox.appendChild(remoteCanvas);
        avatarWrapper.appendChild(audioBox);
        remoteBox.appendChild(avatarWrapper);

        const peerInfo = document.createElement('div');
        peerInfo.className = 'peer-info';

        const nameSpan = document.createElement('span');
        nameSpan.className = 'name';
        
        nameSpan.textContent = getRemotePeerName(peerId);
        
        const statusSpan = document.createElement('span');
        statusSpan.className = 'status';
        statusSpan.textContent = 'Conectado';

        peerInfo.appendChild(nameSpan);
        peerInfo.appendChild(statusSpan);
        remoteBox.appendChild(peerInfo);
        
        boxContainer.appendChild(remoteBox);
        
        startPeerWaveform(event.streams[0], remoteCanvas, avatarWrapper);
    }
};

    peerConnections.set(peerId, pc);
    return pc;
}

async function initiateCall(peerId) {
    const pc = getOrCreatePeerConnection(peerId);
    
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    
    ws.send(JSON.stringify({
        target: peerId,
        offer: offer
    }));
}

function removePeerConnection(peerId) {
    if (peerConnections.has(peerId)) {
        peerConnections.get(peerId).close();
        peerConnections.delete(peerId);
    }
    
    const boxElem = document.getElementById(`box-${peerId}`);
    if (boxElem) {
        boxElem.remove();
    }
}

function startPeerWaveform(stream, canvasElem) {
    const ctx = canvasElem.getContext('2d');
    const audioContext = new AudioContext();
    
    const source = audioContext.createMediaStreamSource(stream);
    const analyser = audioContext.createAnalyser();
    
    source.connect(analyser);
    analyser.fftSize = 512;

    const bufferLength = analyser.fftSize;
    const dataArray = new Uint8Array(bufferLength);

    function draw() {

        if (!document.body.contains(canvasElem)) {
            audioContext.close();
            return;
        }

        setTimeout(() => { 
            requestAnimationFrame(draw); 
        }, 30);

        analyser.getByteTimeDomainData(dataArray);

        ctx.clearRect(0, 0, canvasElem.width, canvasElem.height);
        ctx.beginPath();

        const sliceWidth = canvasElem.width / bufferLength;
        let x = 0;

        for (let i = 0; i < bufferLength; i++) {
            const v = dataArray[i] / 128.0;
            const y = ((v - 1) * canvasElem.height / 2) * 3 + canvasElem.height / 2;

            if (i === 0) { 
                ctx.moveTo(x, y); 
            } else { 
                ctx.lineTo(x, y); 
            }
            x += sliceWidth;
        }

        ctx.strokeStyle = '#00ff88';
        ctx.lineWidth = 2;
        ctx.stroke();
    }

    draw();
}
