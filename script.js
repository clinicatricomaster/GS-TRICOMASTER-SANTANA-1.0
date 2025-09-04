const firebaseConfig = {
  apiKey: "AIzaSyBuFkN2bCUnNvmALla9VgArmvE3yEHfQsk",
  authDomain: "gs-teste-a78e7.firebaseapp.com",
  projectId: "gs-teste-a78e7",
  storageBucket: "gs-teste-a78e7.firebasestorage.app",
  messagingSenderId: "606552902636",
  appId: "1:606552902636:web:e8ba7c1ef6bafbac79cec9"
};
firebase.initializeApp(firebaseConfig);
const db = firebase.firestore();
const auth = firebase.auth();

// UUID generator
function generateUUID() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
        var r = Math.random() * 16 | 0, v = c == 'x' ? r : (r & 0x3 | 0x8);
        return v.toString(16);
    });
}

class DataManager {
    constructor() {
        this.db = firebase.firestore();
        this.data = {
            pacientes: [],
            configData: {
                medicos: {},
                profissionais: {},
                procedimentos: {},
                protocolos: {},
                medicacoes: {}
            }
        };
        this.unsubscribes = {};
    }

    async init() {
        this.stopSync();
        this.unsubscribes.pacientes = this.db.collection('pacientes').onSnapshot(snapshot => {
            this.data.pacientes = snapshot.docs.map(doc => {
                const d = doc.data() || {};
                return { ...d, pacienteId: doc.id };
            });
            this.data.pacientes = this.data.pacientes.map(p => this.migratePacienteData(p));
            refreshUI();
        }, err => {
            console.error('Erro ao sincronizar dados do Firebase:', err);
            showNotification('Erro ao sincronizar dados com o servidor.', true);
        });

        const configCollections = ['medicos', 'profissionais', 'procedimentos', 'protocolos', 'medicacoes'];
        for (const collection of configCollections) {
            this.unsubscribes[collection] = this.db.collection('config').doc(collection).onSnapshot(doc => {
                const d = doc.exists ? (doc.data() || {}) : {};
                this.data.configData[collection] = d.items || {};
                refreshUI();
                if (typeof updateAllConfigSelects === 'function') updateAllConfigSelects();
            }, err => {
                console.error(`Erro ao sincronizar dados da coleção ${collection}:`, err);
            });
        }
    }

    stopSync() {
        for (const key in this.unsubscribes) {
            if (this.unsubscribes[key]) {
                this.unsubscribes[key]();
            }
        }
        this.unsubscribes = {};
    }

    migratePacienteData(paciente) {
        paciente.cronograma = (paciente.cronograma || []).map(s => {
            if (!s.sessionId) s.sessionId = generateUUID();
            if (s.status === 'realizada' || s.status === 'chegada') s.status = 'finalizada';
            if (s.medicamento_necessario === undefined) s.medicamento_necessario = '';
            if (s.medicamento_descricao === undefined) s.medicamento_descricao = '';
            if (s.queda_presente === undefined) s.queda_presente = '';
            if (s.queda_intensidade === undefined) s.queda_intensidade = '';
            if (s.estadoCabelo === undefined) s.estadoCabelo = '';
            if (s.medicacoes === undefined) s.medicacoes = [];
            return s;
        });
        return paciente;
    }

    async addPaciente(paciente) {
        const newDocRef = this.db.collection('pacientes').doc();
        await newDocRef.set({ ...paciente,
            pacienteId: newDocRef.id
        });
        showNotification('Paciente cadastrado no Firebase!');
    }

    async deletePaciente(pacienteId) {
        await this.db.collection('pacientes').doc(pacienteId).delete();
        showNotification('Paciente excluído!');
    }

    async addConfigItem(type, item) {
        const id = generateUUID();
        const newItems = { ...this.data.configData[type], [id]: { ...item, id } };
        await this.db.collection('config').doc(type).set({ items: newItems }, { merge: true });
        showNotification('Item adicionado!');
        // Atualiza estado local e força re-render imediato
        this.data.configData[type] = newItems;
        refreshUI();
        if (typeof updateAllConfigSelects === 'function') updateAllConfigSelects();
    }

    async updateMedicationStatus(id, newStatus) {
        const newItems = { ...this.data.configData.medicacoes };
        if (newItems[id]) {
            newItems[id].ativo = newStatus;

            // --- Start Instant UI Update ---
            // 1. Update local data cache
            this.data.configData.medicacoes = newItems;

            // 2. Refresh all general dropdowns
            if (typeof updateAllConfigSelects === 'function') updateAllConfigSelects();
            
            // 3. Refresh dropdowns inside the session modal if it's open
            const sessionModal = document.getElementById('sessionModal');
            if (sessionModal && !sessionModal.classList.contains('hidden') && typeof renderSessionsList === 'function') {
                renderSessionsList();
            }

            // 4. Refresh the rest of the UI
            if (typeof refreshUI === 'function') refreshUI();
            // --- End Instant UI Update ---

            // Now, update the database in the background
            await this.db.collection('config').doc('medicacoes').set({ items: newItems }, { merge: true });
            showNotification(`Medicação ${newStatus ? 'ativada' : 'desativada'}!`);
        }
    }

    async deleteConfigItem(type, id) {
        const newItems = { ...this.data.configData[type] };
        delete newItems[id];
        await this.db.collection('config').doc(type).set({ items: newItems }, { merge: true });
        showNotification('Item excluído!');
        this.data.configData[type] = newItems;
        refreshUI();
        if (typeof updateAllConfigSelects === 'function') updateAllConfigSelects();
    }

    async updateSession(pacienteId, sessionId, field, value) {
        const paciente = this.getPacienteById(pacienteId);
        if (!paciente) return;
        const session = paciente.cronograma.find(s => s.sessionId === sessionId);
        if (!session) return;
        session[field] = value;
        await this.db.collection('pacientes').doc(pacienteId).update({
            cronograma: paciente.cronograma
        });
    }

    async addSession(pacienteId, sessionData) {
        const paciente = this.getPacienteById(pacienteId);
        if (!paciente) return;

        paciente.cronograma.push({ ...sessionData,
            sessionId: generateUUID()
        });
        paciente.totalSessoes++;
        await this.db.collection('pacientes').doc(pacienteId).update({
            cronograma: paciente.cronograma,
            totalSessoes: paciente.totalSessoes
        });
        showNotification('Sessão avulsa adicionada!');
    }

    async updatePatientStatus(pacienteId, newStatus, dataReavaliacao = null) {
        const paciente = this.getPacienteById(pacienteId);
        if (!paciente) return;

        const updateData = {
            status: newStatus
        };
        if (newStatus === 'finalizado') {
            const lastSession = paciente.cronograma.find(s => s.status === 'finalizada');
            if (lastSession) {
                updateData.dataUltimaSessao = lastSession.data;
            }
            updateData.dataReavaliacao = dataReavaliacao;
        } else if (newStatus === 'ativo') {
            updateData.dataReavaliacao = null;
            updateData.dataUltimaSessao = null;
        }

        await this.db.collection('pacientes').doc(pacienteId).update(updateData);
    }

    getPacientes() {
        return this.data.pacientes;
    }
    getConfigData() {
        return this.data.configData;
    }
    getPacienteById(id) {
        return this.data.pacientes.find(p => p.pacienteId === id);
    }
    getSessionById(pacienteId, sessionId) {
        const paciente = this.getPacienteById(pacienteId);
        return paciente ? paciente.cronograma.find(s => s.sessionId === sessionId) : null;
    }
    getConfigItem(type, id) {
        const item = this.data.configData[type] ? this.data.configData[type][id] : null;
        return item ? {
            id: item.id,
            nome: item.nome,
            displayName: item.displayName,
            ...item
        } : null;
    }
    getConfigArray(type) {
        return Object.values(this.data.configData[type] || {}).sort((a, b) => {
            const aName = a.nome || a.displayName || '';
            const bName = b.nome || b.displayName || '';
            return aName.localeCompare(bName, 'pt-BR');
        });
    }
}

const dataManager = new DataManager();
let currentWeekStart = new Date();
let currentConfigType = '';
let currentPatientId = null;
let currentPage = 1;
let itemsPerPage = 10;
let filteredPacientes = [];

currentWeekStart.setDate(currentWeekStart.getDate() - currentWeekStart.getDay());

function refreshUI() {
    renderPacientes();
    renderCalendar();
    updateStats();
    updateDropdowns();
    if (document.getElementById('configModal').classList.contains('hidden') === false) {
        renderConfigItems();
    }
}

function switchTab(tabName) {
    document.querySelectorAll('[id$="Content"]').forEach(el => el.classList.add('hidden'));
    document.querySelectorAll('[id$="Tab"]').forEach(el => {
        el.className = 'px-6 py-3 font-medium bg-gray-200 text-gray-700 transition-colors';
    });
    document.getElementById(tabName + 'Content').classList.remove('hidden');
    document.getElementById(tabName + 'Tab').className = 'px-6 py-3 font-medium bg-emerald-profound text-white transition-colors';
}

function renderCalendar() {
    const weekEnd = new Date(currentWeekStart);
    weekEnd.setDate(weekEnd.getDate() + 6);

    document.getElementById('weekRange').textContent =
        `${currentWeekStart.toLocaleDateString('pt-BR')} - ${weekEnd.toLocaleDateString('pt-BR')}`;

    const calendarDays = document.getElementById('calendarDays');
    calendarDays.innerHTML = '';

    const allSessions = dataManager.getPacientes().flatMap(p =>
        p.cronograma.map(s => ({
            ...s,
            pacienteId: p.pacienteId,
            pacienteNome: p.nome
        }))
    );

    const todayStr = new Date().toISOString().split('T')[0];

    for (let i = 0; i < 7; i++) {
        const day = new Date(currentWeekStart);
        day.setDate(day.getDate() + i);
        const dayStr = day.toISOString().split('T')[0];
        const daySessions = allSessions.filter(s => s.data === dayStr).sort((a, b) => (a.horario || '').localeCompare(b.horario || ''));

        const isToday = dayStr === todayStr;
        const dayClasses = `
            relative min-h-[120px] p-2 rounded-lg transition-all duration-200
            ${isToday ? 'bg-blue-100 border-2 border-blue-500 shadow-lg' : 'bg-gray-50 border border-gray-200 hover:bg-gray-100'}
        `;

        const dayDiv = document.createElement('div');
        dayDiv.className = dayClasses;

        let dayContent = `
            <div class="font-bold text-lg mb-2 text-center text-gray-800">${day.getDate()}</div>
        `;

        daySessions.forEach(session => {
            const statusColorClass = {
                'agendada': 'bg-blue-100 text-blue-800',
                'finalizada': 'bg-green-100 text-green-800',
                'reavaliacao': 'bg-yellow-100 text-yellow-800'
            }[session.status] || 'bg-gray-200 text-gray-800';

            const procedimento = dataManager.getConfigItem('procedimentos', session.procedimento)?.nome || 'Sem procedimento';

            dayContent += `
                <div class="text-xs p-1 mb-1 rounded-md cursor-pointer hover:opacity-80 transition-opacity ${statusColorClass}" 
                    title="${session.pacienteNome} - ${session.horario || 'Sem horário'} - ${procedimento}"
                    onclick="openSessionModal('${session.pacienteId}')">
                    <span class="font-semibold">${session.horario || 'S/H'}</span> -
                    <span>${session.pacienteNome.split(' ')[0]}</span><br>
                    <span class="text-[10px] opacity-80">${procedimento}</span>
                </div>
            `;
        });

        dayDiv.innerHTML = dayContent;
        calendarDays.appendChild(dayDiv);
    }
}

function renderPacientes() {
    const container = document.getElementById('listaPacientes');
    container.innerHTML = '';

    const searchTerm = document.getElementById('searchInput').value.toLowerCase();
    const dateFilterStart = document.getElementById('dateFilterStart').value;
    const dateFilterEnd = document.getElementById('dateFilterEnd').value;
    const statusFilter = document.getElementById('statusFilter').value;

    filteredPacientes = dataManager.getPacientes().filter(paciente => {
        const matchesName = paciente.nome.toLowerCase().includes(searchTerm);

        if (!dateFilterStart && !dateFilterEnd && (statusFilter === 'todas' || !statusFilter)) {
            return matchesName;
        }

        const hasMatchingSession = (paciente.cronograma || []).some(sessao => {
            const sessionDate = sessao.data;
            const matchesDateRange = (!dateFilterStart || sessionDate >= dateFilterStart) &&
                (!dateFilterEnd || sessionDate <= dateFilterEnd);
            const matchesStatus = statusFilter === 'todas' || sessao.status === statusFilter;

            return matchesDateRange && matchesStatus;
        });

        return matchesName && hasMatchingSession;
    });

    const totalPages = Math.ceil(filteredPacientes.length / itemsPerPage);
    const startIndex = (currentPage - 1) * itemsPerPage;
    const endIndex = startIndex + itemsPerPage;
    const paginatedPacientes = filteredPacientes.slice(startIndex, endIndex);

    paginatedPacientes.forEach(paciente => {
        const finalizadas = (paciente.cronograma || []).filter(s => s.status === 'finalizada').length;
        const progress = Math.round((finalizadas / paciente.totalSessoes) * 100) || 0;
        const statusColor = paciente.status === 'finalizado' ? 'bg-gray-100' : 'bg-white';
        const protocolo = dataManager.getConfigItem('protocolos', paciente.protocolo)?.nome || 'N/A';
        const medico = dataManager.getConfigItem('medicos', paciente.medico)?.nome || 'N/A';

        const sessionsLeft = paciente.totalSessoes - finalizadas;
        const warningAlert = sessionsLeft === 1 && paciente.status !== 'finalizado' ?
            '<div class="bg-yellow-100 border border-yellow-400 text-yellow-700 px-3 py-2 rounded text-sm mt-2">⚠️ Falta apenas 1 sessão para finalizar o tratamento!</div>' : '';

        const isReavaliacaoNeeded = paciente.status === 'finalizado' && !paciente.dataReavaliacao;
        const reavaliacaoAlert = isReavaliacaoNeeded ? `
            <div class="mt-2 bg-red-100 border border-red-400 text-red-700 px-3 py-2 rounded text-sm">
                <p class="font-semibold">🚨 Reavaliação Pendente!</p>
                <p>Última sessão: ${paciente.dataUltimaSessao ? new Date(paciente.dataUltimaSessao + 'T00:00:00').toLocaleDateString('pt-BR') : 'N/A'}</p>
                <p>Agendar para:</p>
                <input type="date" value="" onchange="updateReavaliacaoDate('${paciente.pacienteId}', this.value)" class="mt-1 px-2 py-1 border rounded text-xs text-black w-full">
            </div>
        ` : '';

        const reavaliacaoAgendadaAlert = paciente.status === 'finalizado' && paciente.dataReavaliacao ? `
            <div class="mt-2 bg-purple-100 border border-purple-400 text-purple-700 px-3 py-2 rounded text-sm">
                <p class="font-semibold">📅 Reavaliação agendada para: ${new Date(paciente.dataReavaliacao + 'T00:00:00').toLocaleDateString('pt-BR')}</p>
                <p>Alterar data:</p>
                <input type="date" value="${paciente.dataReavaliacao}" onchange="updateReavaliacaoDate('${paciente.pacienteId}', this.value)" class="mt-1 px-2 py-1 border rounded text-xs text-black w-full">
            </div>
        ` : '';

        const div = document.createElement('div');
        div.className = `${statusColor} rounded-lg p-6 shadow-md paciente-item`;
        div.innerHTML = `
            <div class="flex justify-between items-center">
                <div>
                    <h3 class="font-bold text-lg text-gray-800 paciente-nome">${paciente.nome} ${paciente.status === 'finalizado' ? '<span class="text-sm font-normal text-gold-500">(Finalizado)</span>' : ''}</h3>
                    <p class="text-sm text-gray-600">${medico} • ${paciente.tipo}</p>
                    <p class="text-sm text-gray-500">Protocolo: ${protocolo} | Progresso: ${finalizadas}/${paciente.totalSessoes} (${progress}%)</p>
                </div>
                <div class="space-x-2">
                    <button onclick="openSessionModal('${paciente.pacienteId}')" class="bg-gold-500 text-white font-semibold px-4 py-2 rounded-lg hover:bg-gold-600 transition-colors">Gerenciar</button>
                    <button onclick="deletePaciente('${paciente.pacienteId}')" class="bg-red-500 text-white font-semibold px-4 py-2 rounded-lg hover:bg-red-600 transition-colors">Excluir</button>
                </div>
            </div>
            <div class="w-full bg-gray-200 rounded-full h-2 mt-4">
                <div class="bg-emerald-profound h-2 rounded-full" style="width: ${progress}%"></div>
            </div>
            ${warningAlert}
            ${reavaliacaoAlert}
            ${reavaliacaoAgendadaAlert}
        `;
        container.appendChild(div);
    });

    document.getElementById('pageInfo').textContent = `Página ${currentPage} de ${totalPages || 1}`;
    document.getElementById('prevPage').disabled = currentPage === 1;
    document.getElementById('nextPage').disabled = currentPage === totalPages || totalPages === 0;
}

function updateDropdowns() {
    const dropdowns = [{
        id: 'medicoInput',
        data: dataManager.getConfigArray('medicos'),
        placeholder: 'Selecione o médico'
    }, {
        id: 'protocoloInput',
        data: dataManager.getConfigArray('protocolos'),
        placeholder: 'Selecione o protocolo'
    }];

    dropdowns.forEach(({
        id,
        data,
        placeholder
    }) => {
        const select = document.getElementById(id);
        if (select) {
            select.innerHTML = `<option value="">${placeholder}</option>` +
                data.map(item => `<option value="${item.id}">${item.nome}</option>`).join('');
        }
    });
}

function updateStats() {
    const today = new Date();
    const todayStr = today.toISOString().split('T')[0];
    const currentMonth = today.getMonth();
    const currentYear = today.getFullYear();
    const allSessions = dataManager.getPacientes().flatMap(p =>
        p.cronograma.map(s => ({
            ...s,
            pacienteId: p.pacienteId
        }))
    );

    const currentMonthSessions = allSessions.filter(s => {
        const sessionDate = new Date(s.data);
        return sessionDate.getMonth() === currentMonth && sessionDate.getFullYear() === currentYear;
    });

    const finalizadasThisMonth = currentMonthSessions.filter(s => s.status === 'finalizada');
    const patientsInTreatment = dataManager.getPacientes().filter(p => p.status !== 'finalizado').length;

    const overdueSessions = allSessions.filter(s => {
        const sessionDate = new Date(s.data + 'T00:00:00');
        const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
        const isOverdue = sessionDate < todayMidnight;
        const isNotFinalized = s.status !== 'finalizada' && s.status !== 'reavaliacao';
        return isOverdue && isNotFinalized;
    });

    const pacientesPendentesReavaliacao = dataManager.getPacientes().filter(p => p.status === 'finalizado' && !p.dataReavaliacao).length;

    document.getElementById('totalPacientes').textContent = dataManager.getPacientes().length;
    document.getElementById('pacientesComSessao').textContent = patientsInTreatment;
    document.getElementById('finalizadas').textContent = finalizadasThisMonth.length;
    document.getElementById('reavaliacaoPendentes').textContent = pacientesPendentesReavaliacao;
    document.getElementById('atrasadas').textContent = overdueSessions.length;
}

function showNotification(message, isError = false) {
    const notification = document.getElementById('notification');
    notification.textContent = message;
    notification.classList.remove('hidden', 'bg-green-500', 'bg-red-500', 'bg-emerald-profound', 'text-white', 'bg-red-500', 'text-white', 'transform', 'translate-x-full');
    notification.classList.add(isError ? 'bg-red-500' : 'bg-emerald-profound', 'text-white', 'transition-all', 'duration-300');
    notification.classList.remove('translate-x-full');

    setTimeout(() => {
        notification.classList.add('translate-x-full');
    }, 3000);
}

document.addEventListener('DOMContentLoaded', () => {
    // Inicializa atualização de dropdowns e limpeza de dados de teste
    setTimeout(() => { if (typeof updateAllConfigSelects === 'function') updateAllConfigSelects(); }, 0);

    dataManager.init();

    document.getElementById('pacientesTab').onclick = () => switchTab('pacientes');
    document.getElementById('relatoriosTab').onclick = () => switchTab('relatorios');
    document.getElementById('configTab').onclick = () => switchTab('config');

    document.getElementById('prevWeek').onclick = () => {
        currentWeekStart.setDate(currentWeekStart.getDate() - 7);
        refreshUI();
    };
    document.getElementById('nextWeek').onclick = () => {
        currentWeekStart.setDate(currentWeekStart.getDate() + 7);
        refreshUI();
    };
    document.getElementById('currentWeek').onclick = () => {
        currentWeekStart = new Date();
        currentWeekStart.setDate(currentWeekStart.getDate() - currentWeekStart.getDay());
        refreshUI();
    };

    document.getElementById('novoPacienteBtn').onclick = () => {
        document.getElementById('novoPacienteForm').classList.toggle('hidden');
    };
    document.getElementById('cancelarPaciente').onclick = () => {
        document.getElementById('novoPacienteForm').classList.add('hidden');
        clearForm();
    };
    document.getElementById('procurarPacienteBtn').onclick = () => {
        document.getElementById('procurarPacienteForm').classList.toggle('hidden');
    };

    document.getElementById('searchInput').oninput = refreshUI;
    document.getElementById('dateFilterStart').onchange = refreshUI;
    document.getElementById('dateFilterEnd').onchange = refreshUI;
    document.getElementById('statusFilter').onchange = refreshUI;
    document.getElementById('limparBusca').onclick = () => {
        document.getElementById('searchInput').value = '';
        document.getElementById('dateFilterStart').value = '';
        document.getElementById('dateFilterEnd').value = '';
        document.getElementById('statusFilter').value = 'todas';
        currentPage = 1;
        refreshUI();
    };

    document.getElementById('prevPage').onclick = () => {
        if (currentPage > 1) {
            currentPage--;
            refreshUI();
        }
    };
    document.getElementById('nextPage').onclick = () => {
        const totalPages = Math.ceil(filteredPacientes.length / itemsPerPage);
        if (currentPage < totalPages) {
            currentPage++;
            refreshUI();
        }
    };

    document.getElementById('salvarPaciente').onclick = async () => {
        const nome = document.getElementById('nomeInput').value.trim();
        const medicoId = document.getElementById('medicoInput').value;
        const protocoloId = document.getElementById('protocoloInput').value;
        const tipo = document.getElementById('tipoInput').value;
        const inicio = document.getElementById('inicioInput').value;

        if (!nome || !medicoId || !protocoloId || !tipo || !inicio) {
            showNotification('Preencha todos os campos!', true);
            return;
        }

        const protocolo = dataManager.getConfigItem('protocolos', protocoloId);
        if (!protocolo) {
            showNotification('Protocolo não encontrado!', true);
            return;
        }
        const cronograma = generateSchedule(inicio, protocolo);

        await dataManager.addPaciente({
            nome,
            medico: medicoId,
            protocolo: protocoloId,
            tipo,
            inicio,
            cronograma,
            totalSessoes: protocolo.sessoes,
            status: 'ativo'
        });

        document.getElementById('novoPacienteForm').classList.add('hidden');
        clearForm();
    };

    window.deletePaciente = async (pacienteId) => {
        if (confirm('Excluir este paciente?')) {
            await dataManager.deletePaciente(pacienteId);
        }
    }

    window.openSessionModal = (pacienteId) => {
        currentPatientId = pacienteId;
        const paciente = dataManager.getPacienteById(pacienteId);
        if (!paciente) {
            showNotification('Paciente não encontrado!', true);
            return;
        }

        const finalizadas = (paciente.cronograma || []).filter(s => s.status === 'finalizada').length;
        const progress = Math.round((finalizadas / paciente.totalSessoes) * 100) || 0;
        const protocolo = dataManager.getConfigItem('protocolos', paciente.protocolo)?.nome || 'N/A';
        const medico = dataManager.getConfigItem('medicos', paciente.medico)?.nome || 'N/A';

        document.getElementById('sessionModalTitle').textContent = `Sessões - ${paciente.nome}`;
        document.getElementById('patientInfo').innerHTML = `
            <h3 class="font-bold text-lg text-gray-800">${paciente.nome}</h3>
            <p class="text-sm text-gray-600">${medico} • ${paciente.tipo} • ${protocolo}</p>
            <p class="text-sm text-gray-500">Progresso: ${finalizadas}/${paciente.totalSessoes} sessões finalizadas (${progress}%) • Status: ${paciente.status || 'ativo'}</p>
        `;

        document.getElementById('finishTreatmentBtn').classList.toggle('hidden', paciente.status === 'finalizado');
        document.getElementById('reopenTreatmentBtn').classList.toggle('hidden', paciente.status !== 'finalizado');

        renderSessionsList();
        document.getElementById('sessionModal').classList.remove('hidden');
    }

    window.closeSessionModal = () => {
        document.getElementById('sessionModal').classList.add('hidden');
        currentPatientId = null;
        refreshUI();
    }

    function renderSessionsList() {
        const container = document.getElementById('sessionsList');
        container.innerHTML = '';
        const paciente = dataManager.getPacienteById(currentPatientId);
        if (!paciente) return;

        const timeSlots = [];
        for (let hour = 8; hour < 20; hour++) {
            timeSlots.push(`${hour.toString().padStart(2, '0')}:00`);
            if (hour < 19) {
                timeSlots.push(`${hour.toString().padStart(2, '0')}:30`);
            }
        }
        const professionalOptions = dataManager.getConfigArray('profissionais').map(p => `<option value="${p.id}">${p.nome}</option>`).join('');
        const procedimentoOptions = dataManager.getConfigArray('procedimentos').map(p => `<option value="${p.id}">${p.nome}</option>`).join('');
        const medicationOptions = dataManager.getConfigArray('medicacoes').filter(m => m.ativo !== false).map(m => `<option value="${m.id}">${m.displayName || m.nome}</option>`).join('');

        (paciente.cronograma || []).forEach(sessao => {
            const sessionHtml = createSessionHtml(paciente, sessao, timeSlots, professionalOptions, procedimentoOptions, medicationOptions);
            container.appendChild(sessionHtml);
        });
    }

    function createSessionHtml(paciente, sessao, timeSlots, professionalOptions, procedimentoOptions, medicationOptions) {
        const div = document.createElement('div');
        div.className = 'bg-white rounded-lg p-6 shadow-md';
        const isFinalizada = sessao.status === 'finalizada';
        const isFinalized = paciente.status === 'finalizado';
        const isReadOnly = isFinalizada || isFinalized;

        const statusColors = {
            'agendada': '#2563eb',
            'finalizada': '#16a34a',
            'reavaliacao': '#dc2626'
        };

        const requiredFieldsFilled = [sessao.data, sessao.horario, sessao.profissional, sessao.procedimento].every(field => field);
        const isMedNecessarioSim = sessao.medicamento_necessario === 'sim';
        const requiredMedicationFilled = !isMedNecessarioSim || (isMedNecessarioSim && sessao.medicamento_descricao && sessao.medicamento_descricao.trim() !== '');

        const canEncerrarSession = !isFinalizada && !isFinalized && requiredFieldsFilled && requiredMedicationFilled;

        let medicationsHtml = '';
        const hasMedications = (sessao.medicacoes && sessao.medicacoes.length > 0);

        const isMedicationSectionReadOnly = isFinalizada || isFinalized;

        if (isMedicationSectionReadOnly) {
            medicationsHtml = `
                <div class="mb-4">
                    <label class="block text-sm font-medium text-gray-500 mb-2">Medicações:</label>
                    <div class="space-y-2">
                        ${(sessao.medicacoes || []).map(medRef => {
                            const med = dataManager.getConfigItem('medicacoes', medRef.medicationId);
                            const displayName = med ? (med.displayName || med.nome) : 'Medicação desconhecida';
                            return `
                                <div class="bg-gray-100 px-4 py-2 rounded-lg text-sm">
                                    <span>${displayName} - Qtd: ${medRef.quantidade || 'N/A'}</span>
                                </div>
                            `;
                        }).join('')}
                    </div>
                </div>
            `;
        } else {
            medicationsHtml = `
                <div class="mb-4">
                    <label class="block text-sm font-medium text-gray-500 mb-2">Medicações:</label>
                    <div class="flex items-center gap-2 mb-2">
                        <select id="medSelect-${sessao.sessionId}" class="flex-1 px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-gold-500">
                            <option value="">Selecione a medicação</option>
                            ${medicationOptions}
                        </select>
                        <input type="number" id="medQuantity-${sessao.sessionId}" placeholder="Qtd" step="any" min="0" class="w-24 px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-gold-500">
                        <button onclick="addMedicationToSession('${sessao.sessionId}')" class="bg-emerald-profound text-white px-4 py-2 rounded-lg text-sm hover:opacity-90 transition-opacity">Adicionar</button>
                    </div>

                    <div class="space-y-2">
                        ${(sessao.medicacoes || []).map(medRef => {
                            const med = dataManager.getConfigItem('medicacoes', medRef.medicationId);
                            const displayName = med ? (med.displayName || med.nome) : 'Medicação desconhecida';
                            return `
                                <div class="flex justify-between items-center bg-gray-100 px-4 py-2 rounded-lg text-sm">
                                    <span>${displayName} - Qtd: ${medRef.quantidade || 'N/A'}</span>
                                    <button onclick="removeMedicationFromSession('${sessao.sessionId}', '${medRef.medicationId}')" class="text-red-500 hover:text-red-700 text-base">✕</button>
                                </div>
                            `;
                        }).join('')}
                    </div>
                </div>
            `;
        }

        const medicamentoDescricaoHidden = sessao.medicamento_necessario === 'sim' ? '' : 'hidden';

        const encerrarBtnHtml = canEncerrarSession ?
            `<button onclick="encerrarSession('${sessao.sessionId}')" class="px-6 py-2 rounded-lg text-white font-semibold bg-gold-500 hover:bg-gold-600 transition-colors">Encerrar Sessão</button>` :
            `<button disabled class="px-6 py-2 rounded-lg text-white font-semibold bg-gray-400 cursor-not-allowed" title="Preencha todos os campos obrigatórios para encerrar a sessão.">Encerrar Sessão</button>`;

        div.innerHTML = `
            <div class="mb-4">
                <h4 class="font-bold text-xl text-gray-800">Sessão ${paciente.cronograma.indexOf(sessao) + 1} ${isFinalizada ? '✅' : ''}</h4>
                ${isFinalizada ? '<p class="text-sm text-green-600 font-medium">Sessão finalizada.</p>' : ''}
            </div>
            <div class="grid grid-cols-1 md:grid-cols-5 gap-4 mb-4">
                <div>
                    <label class="block text-sm font-medium text-gray-500 mb-1">Data:</label>
                    <input type="date" value="${sessao.data}" onchange="updateSession('${sessao.sessionId}', 'data', this.value)" class="px-4 py-2 border rounded-lg w-full ${isReadOnly ? 'bg-gray-100 cursor-not-allowed' : 'focus:outline-none focus:ring-2 focus:ring-gold-500'}" ${isReadOnly ? 'disabled' : ''}>
                </div>
                <div>
                    <label class="block text-sm font-medium text-gray-500 mb-1">Hora:</label>
                    <select onchange="updateSession('${sessao.sessionId}', 'horario', this.value)" class="px-4 py-2 border rounded-lg w-full ${isReadOnly ? 'bg-gray-100 cursor-not-allowed' : 'focus:outline-none focus:ring-2 focus:ring-gold-500'}" ${isReadOnly ? 'disabled' : ''}>
                        <option value="">Selecione</option>
                        ${timeSlots.map(time => `<option value="${time}" ${sessao.horario === time ? 'selected' : ''}>${time}</option>`).join('')}
                    </select>
                </div>
                <div>
                    <label class="block text-sm font-medium text-gray-500 mb-1">Profissional:</label>
                    <select onchange="updateSession('${sessao.sessionId}', 'profissional', this.value)" class="px-4 py-2 border rounded-lg w-full ${isReadOnly ? 'bg-gray-100 cursor-not-allowed' : 'focus:outline-none focus:ring-2 focus:ring-gold-500'}" ${isReadOnly ? 'disabled' : ''}>
                        <option value="">Selecione</option>
                        ${professionalOptions.replace(`value="${sessao.profissional}"`, `value="${sessao.profissional}" selected`)}
                    </select>
                </div>
                <div>
                    <label class="block text-sm font-medium text-gray-500 mb-1">Procedimento:</label>
                    <select onchange="updateSession('${sessao.sessionId}', 'procedimento', this.value)" class="px-4 py-2 border rounded-lg w-full ${isReadOnly ? 'bg-gray-100 cursor-not-allowed' : 'focus:outline-none focus:ring-2 focus:ring-gold-500'}" ${isReadOnly ? 'disabled' : ''}>
                        <option value="">Selecione</option>
                        ${procedimentoOptions.replace(`value="${sessao.procedimento}"`, `value="${sessao.procedimento}" selected`)}
                    </select>
                </div>

                <div class="col-span-1">
                    <label class="block text-sm font-medium text-gray-500 mb-1">Status:</label>
                    <span class="px-4 py-2 border rounded-lg w-full font-medium" style="color: ${statusColors[sessao.status] || '#000'};">
                        ${sessao.status === 'agendada' ? '🔵 Agendada' : sessao.status === 'finalizada' ? '🟢 Finalizada' : '🟡 Reavaliação'}
                    </span>
                </div>
            </div>

            ${medicationsHtml}

            <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                <div class="col-span-1">
                    <label class="block text-sm font-medium text-gray-500 mb-1">Precisa de medicação?</label>
                    <select id="medicamentoNecessario-${sessao.sessionId}" onchange="updateMedicamentoDropdowns('${sessao.sessionId}')" class="px-4 py-2 border rounded-lg w-full ${isReadOnly ? 'bg-gray-100 cursor-not-allowed' : 'focus:outline-none focus:ring-2 focus:ring-gold-500'}" ${isReadOnly ? 'disabled' : ''}>
                        <option value="">Selecione</option>
                        <option value="sim" ${sessao.medicamento_necessario === 'sim' ? 'selected' : ''}>Sim</option>
                        <option value="nao" ${sessao.medicamento_necessario === 'nao' ? 'selected' : ''}>Não</option>
                    </select>
                </div>
                <div id="medicamentoDescricaoDiv-${sessao.sessionId}" class="col-span-1 ${sessao.medicamento_necessario === 'sim' ? '' : 'hidden'}">
                    <label class="block text-sm font-medium text-gray-500 mb-1">Descrição do medicamento:</label>
                    <textarea id="medicamentoDescricao-${sessao.sessionId}" onchange="updateSession('${sessao.sessionId}', 'medicamento_descricao', this.value)" rows="1" class="px-4 py-2 border rounded-lg w-full resize-none ${isReadOnly ? 'bg-gray-100 cursor-not-allowed' : 'focus:outline-none focus:ring-2 focus:ring-gold-500'}" ${isReadOnly ? 'disabled' : ''}>${sessao.medicamento_descricao || ''}</textarea>
                </div>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                <div>
                    <label class="block text-sm font-medium text-gray-500 mb-1">Está com queda?</label>
                    <select id="quedaPresente-${sessao.sessionId}" onchange="updateQuedaDropdowns('${sessao.sessionId}')" class="px-4 py-2 border rounded-lg w-full ${isReadOnly ? 'bg-gray-100 cursor-not-allowed' : 'focus:outline-none focus:ring-2 focus:ring-gold-500'}" ${isReadOnly ? 'disabled' : ''}>
                        <option value="">Selecione</option>
                        <option value="sim" ${sessao.queda_presente === 'sim' ? 'selected' : ''}>Sim</option>
                        <option value="nao" ${sessao.queda_presente === 'nao' ? 'selected' : ''}>Não</option>
                    </select>
                </div>
                <div id="quedaIntensidadeDiv-${sessao.sessionId}" class="col-span-1 ${sessao.queda_presente === 'sim' ? '' : 'hidden'}">
                    <label class="block text-sm font-medium text-gray-500 mb-1">Queda do cabelo está:</label>
                    <select onchange="updateSession('${sessao.sessionId}', 'queda_intensidade', this.value)" class="px-4 py-2 border rounded-lg w-full ${isReadOnly ? 'bg-gray-100 cursor-not-allowed' : 'focus:outline-none focus:ring-2 focus:ring-gold-500'}" ${isReadOnly ? 'disabled' : ''}>
                        <option value="">Selecione</option>
                        <option value="excessiva" ${sessao.queda_intensidade === 'excessiva' ? 'selected' : ''}>Excessiva</option>
                        <option value="moderada" ${sessao.queda_intensidade === 'moderada' ? 'selected' : ''}>Moderada</option>
                    </select>
                </div>
                <div>
                    <label class="block text-sm font-medium text-gray-500 mb-1">Seu cabelo está:</label>
                    <select onchange="updateSession('${sessao.sessionId}', 'estadoCabelo', this.value)" class="px-4 py-2 border rounded-lg w-full ${isReadOnly ? 'bg-gray-100 cursor-not-allowed' : 'focus:outline-none focus:ring-2 focus:ring-gold-500'}" ${isReadOnly ? 'disabled' : ''}>
                        <option value="">Selecione</option>
                        <option value="normal" ${sessao.estadoCabelo === 'normal' ? 'selected' : ''}>Normal</option>
                        <option value="seco" ${sessao.estadoCabelo === 'seco' ? 'selected' : ''}>Seco</option>
                        <option value="oleoso" ${sessao.estadoCabelo === 'oleoso' ? 'selected' : ''}>Oleoso</option>
                        <option value="descamando" ${sessao.estadoCabelo === 'descamando' ? 'selected' : ''}>Descamando</option>
                    </select>
                </div>
            </div>

            <div class="flex justify-end space-x-3 mt-6">
                ${!isFinalizada && !isFinalized ? encerrarBtnHtml : ''}
                ${isFinalizada && !isFinalized ? `
                <button onclick="reabrirSessionWithPassword('${sessao.sessionId}')" class="bg-emerald-profound text-white font-semibold px-6 py-2 rounded-lg hover:opacity-90 transition-opacity">Reabrir</button>
                ` : ''}
                ${isFinalizada || isFinalized ? '' : `
                <button onclick="deleteSession('${sessao.sessionId}')" class="bg-red-500 text-white font-semibold px-6 py-2 rounded-lg hover:bg-red-600 transition-colors">Excluir</button>
                `}
            </div>
        `;
        return div;
    }

    window.isQuedaPresente = (sessao) => { return sessao.queda_presente === 'sim'; }
    window.updateQuedaDropdowns = async (sessionId) => {
        const quedaPresenteSelect = document.getElementById(`quedaPresente-${sessionId}`);
        const quedaIntensidadeDiv = document.getElementById(`quedaIntensidadeDiv-${sessionId}`);
        const session = dataManager.getSessionById(currentPatientId, sessionId);
        if (!session) return;

        session.queda_presente = quedaPresenteSelect.value;
        if (quedaPresenteSelect.value === 'sim') {
            quedaIntensidadeDiv.classList.remove('hidden');
        } else {
            quedaIntensidadeDiv.classList.add('hidden');
            session.queda_intensidade = '';
        }
        await dataManager.updateSession(currentPatientId, sessionId, 'queda_presente', session.queda_presente);
        await dataManager.updateSession(currentPatientId, sessionId, 'queda_intensidade', session.queda_intensidade);
        renderSessionsList();
    }

    window.updateMedicamentoDropdowns = async (sessionId) => {
        const medicamentoNecessarioSelect = document.getElementById(`medicamentoNecessario-${sessionId}`);
        const medicamentoDescricaoDiv = document.getElementById(`medicamentoDescricaoDiv-${sessionId}`);
        const session = dataManager.getSessionById(currentPatientId, sessionId);
        if (!session) return;

        session.medicamento_necessario = medicamentoNecessarioSelect.value;
        if (medicamentoNecessarioSelect.value === 'sim') {
            medicamentoDescricaoDiv.classList.remove('hidden');
        } else {
            medicamentoDescricaoDiv.classList.add('hidden');
            session.medicamento_descricao = '';
        }
        await dataManager.updateSession(currentPatientId, sessionId, 'medicamento_necessario', session.medicamento_necessario);
        await dataManager.updateSession(currentPatientId, sessionId, 'medicamento_descricao', session.medicamento_descricao);
        renderSessionsList();
    }

    window.encerrarSession = async (sessionId) => {
        const paciente = dataManager.getPacienteById(currentPatientId);
        if (!paciente) return;
        const session = paciente.cronograma.find(s => s.sessionId === sessionId);
        if (!session) return;

        if (confirm('Tem certeza que deseja encerrar esta sessão?')) {
            await dataManager.updateSession(currentPatientId, sessionId, 'status', 'finalizada');
            renderSessionsList();
            showNotification('Sessão encerrada!');
        }
    }

    window.reabrirSessionWithPassword = async (sessionId) => {
        const passwordModal = document.getElementById('passwordModal');
        const passwordInput = document.getElementById('passwordInput');
        const confirmPasswordBtn = document.getElementById('confirmPasswordBtn');

        passwordInput.value = '';
        passwordModal.classList.remove('hidden');

        const handleConfirm = async () => {
            const password = passwordInput.value;
            const correctPassword = '1970';

            if (password === correctPassword) {
                const paciente = dataManager.getPacienteById(currentPatientId);
                const session = paciente.cronograma.find(s => s.sessionId === sessionId);
                if (session) {
                    await dataManager.updateSession(currentPatientId, sessionId, 'status', 'agendada');
                    renderSessionsList();
                    showNotification('Sessão reaberta com sucesso!');
                }

    window.closePasswordModal = () => {
        const passwordModal = document.getElementById('passwordModal');
        const confirmPasswordBtn = document.getElementById('confirmPasswordBtn');
        if (confirmPasswordBtn) {
            // remove possíveis listeners antigos
            confirmPasswordBtn.replaceWith(confirmPasswordBtn.cloneNode(true));
        }
        if (passwordModal) passwordModal.classList.add('hidden');
    };
                passwordModal.classList.add('hidden');
                confirmPasswordBtn.removeEventListener('click', handleConfirm);
            } else {
                showNotification('Senha incorreta!', true);
                passwordInput.value = '';
            }
        };

        confirmPasswordBtn.addEventListener('click', handleConfirm);
        document.getElementById('cancelPasswordBtn').onclick = () => {
            passwordModal.classList.add('hidden');
            confirmPasswordBtn.removeEventListener('click', handleConfirm);
        };
    }

    window.updateReavaliacaoDate = async (pacienteId, newDate) => {
        const paciente = dataManager.getPacienteById(pacienteId);
        if (paciente) {
            await dataManager.updatePatientStatus(pacienteId, 'finalizado', newDate);
            showNotification(`Reavaliação agendada para ${new Date(newDate + 'T00:00:00').toLocaleDateString('pt-BR')}.`);
        }
    }

    window.updateSession = async (sessionId, field, value) => {
        const session = dataManager.getSessionById(currentPatientId, sessionId);
        if (!session) return;

        const isTreatmentFinalized = dataManager.getPacienteById(currentPatientId).status === 'finalizado';
        const isSessionFinalizada = session.status === 'finalizada';

        if (isSessionFinalizada || isTreatmentFinalized) {
            showNotification('Não é possível editar esta sessão. Reabra o tratamento para fazer alterações.', true);
            renderSessionsList();
            return;
        }

        await dataManager.updateSession(currentPatientId, sessionId, field, value);
        renderSessionsList();
    }

    window.addMedicationToSession = async (sessionId) => {
        const medSelect = document.getElementById(`medSelect-${sessionId}`);
        const quantityInput = document.getElementById(`medQuantity-${sessionId}`);

        const medicationId = medSelect.value;
        const quantity = parseFloat(quantityInput.value);

        if (!medicationId || isNaN(quantity) || quantity <= 0) {
            showNotification('Selecione uma medicação e digite uma quantidade válida!', true);
            return;
        }

        const paciente = dataManager.getPacienteById(currentPatientId);
        const session = paciente.cronograma.find(s => s.sessionId === sessionId);
        if (!session) return;

        if (!session.medicacoes) {
            session.medicacoes = [];
        }

        const existingMedication = session.medicacoes.find(m => m.medicationId === medicationId);

        if (existingMedication) {
            existingMedication.quantidade = parseFloat(existingMedication.quantidade) + quantity;
        } else {
            session.medicacoes.push({
                medicationId,
                quantidade: quantity
            });
        }

        medSelect.value = '';
        quantityInput.value = '';

        await dataManager.db.collection('pacientes').doc(currentPatientId).update({
            cronograma: paciente.cronograma
        });
        renderSessionsList();
    }

    window.removeMedicationFromSession = async (sessionId, medicationId) => {
        const paciente = dataManager.getPacienteById(currentPatientId);
        const session = paciente.cronograma.find(s => s.sessionId === sessionId);
        if (!session) return;

        session.medicacoes = session.medicacoes.filter(m => m.medicationId !== medicationId);
        await dataManager.db.collection('pacientes').doc(currentPatientId).update({
            cronograma: paciente.cronograma
        });
        renderSessionsList();
    }

    window.deleteSession = async (sessionId) => {
        const paciente = dataManager.getPacienteById(currentPatientId);
        if (!paciente) return;
        const session = paciente.cronograma.find(s => s.sessionId === sessionId);

        if (session.status === 'finalizada') {
            showNotification('Não é possível excluir uma sessão finalizada. Reabra a sessão para editar.', true);
            return;
        }

        if (confirm('Excluir esta sessão?')) {
            paciente.cronograma = paciente.cronograma.filter(s => s.sessionId !== sessionId);
            paciente.totalSessoes--;
            await dataManager.db.collection('pacientes').doc(currentPatientId).update({
                cronograma: paciente.cronograma,
                totalSessoes: paciente.totalSessoes
            });
            renderSessionsList();
            showNotification('Sessão excluída!');
        }
    }

    document.getElementById('addSessionBtn').onclick = async () => {
        const paciente = dataManager.getPacienteById(currentPatientId);
        if (!paciente) return;

        const lastSession = paciente.cronograma[paciente.cronograma.length - 1];
        let newDate = new Date();
        if (lastSession) {
            const [year, month, day] = lastSession.data.split('-').map(Number);
            newDate = new Date(year, month - 1, day);
            newDate.setDate(newDate.getDate() + 7);
        }

        await dataManager.addSession(currentPatientId, {
            data: newDate.toISOString().split('T')[0],
            status: 'agendada',
            horario: '',
            profissional: '',
            procedimento: '',
            medicacoes: []
        });
    };

    document.getElementById('finishTreatmentBtn').onclick = async () => {
        const paciente = dataManager.getPacienteById(currentPatientId);
        if (!paciente) return;
        if (confirm('Finalizar o tratamento deste paciente?')) {
            const lastSession = paciente.cronograma.find(s => s.status === 'finalizada');
            const dataUltimaSessao = lastSession ? lastSession.data : null;
            await dataManager.updatePatientStatus(paciente.pacienteId, 'finalizado', null);
            await dataManager.db.collection('pacientes').doc(paciente.pacienteId).update({
                dataUltimaSessao
            });
            openSessionModal(currentPatientId);
            showNotification('Tratamento finalizado! Reavaliação pendente.', false);
        }
    };

    document.getElementById('reopenTreatmentBtn').onclick = async () => {
        const paciente = dataManager.getPacienteById(currentPatientId);
        if (!paciente) return;
        if (confirm('Reabrir o tratamento deste paciente?')) {
            await dataManager.updatePatientStatus(paciente.pacienteId, 'ativo');
            openSessionModal(currentPatientId);
            showNotification('Tratamento reaberto!');
        }
    };

    window.openConfigModal = (type) => {
        currentConfigType = type;
        const titles = {
            medicos: '👨‍⚕️ Gerenciar Médicos',
            profissionais: '👩‍💼 Gerenciar Profissionais',
            procedimentos: '💉 Gerenciar Procedimentos',
            protocolos: '📋 Gerenciar Protocolos',
            medicacoes: '💊 Gerenciar Medicações'
        };

        document.getElementById('modalTitle').textContent = titles[type];
        document.getElementById('protocolForm').classList.toggle('hidden', type !== 'protocolos');
        document.getElementById('medicationForm').classList.toggle('hidden', type !== 'medicacoes');
        document.getElementById('regularForm').classList.toggle('hidden', type === 'protocolos' || type === 'medicacoes');
        if (type !== 'protocolos' && type !== 'medicacoes') {
            document.getElementById('newItemInput').placeholder = `Nome do ${type.slice(0, -1)}`;
        }

        
        // Limpa campos de entrada ao trocar de menu para evitar "levar" o último valor
        const newItem = document.getElementById('newItemInput');
        if (newItem) newItem.value = '';

        // Limpa formulários específicos
        const pn = document.getElementById('protocolName');
        const ps = document.getElementById('protocolSessions');
        const pf = document.getElementById('protocolFrequency');
        const wk = document.getElementById('weeklyCount');
        const bq = document.getElementById('biweeklyCount');
        const mn = document.getElementById('monthlyCount');
        if (pn) pn.value = '';
        if (ps) ps.value = '';
        if (pf) { pf.value = ''; }
        if (wk) wk.value = '';
        if (bq) bq.value = '';
        if (mn) mn.value = '';
        const mnf = document.getElementById('mixedFrequencyOptions');
        if (mnf) mnf.classList.add('hidden');

        const medN = document.getElementById('medicationName');
        const medR = document.getElementById('medicationRef');
        const medL = document.getElementById('medicationLote');
        const medV = document.getElementById('medicationValidade');
        if (medN) medN.value = '';
        if (medR) medR.value = '';
        if (medL) medL.value = '';
        if (medV) medV.value = '';
    
        document.getElementById('configModal').classList.remove('hidden');
        // Foco inteligente no campo principal
        if (type === 'protocolos') { const pn = document.getElementById('protocolName'); if (pn) pn.focus(); }
        else if (type === 'medicacoes') { const medN = document.getElementById('medicationName'); if (medN) medN.focus(); }
        else { const ni = document.getElementById('newItemInput'); if (ni) ni.focus(); }
        renderConfigItems();
    }

    document.getElementById('protocolFrequency').onchange = function () {
        document.getElementById('mixedFrequencyOptions').classList.toggle('hidden', this.value !== 'mista');
    };

    window.addProtocol = async () => {
        const nome = document.getElementById('protocolName').value.trim();
        const sessoes = parseInt(document.getElementById('protocolSessions').value);
        const frequencia = document.getElementById('protocolFrequency').value;

        if (!nome || isNaN(sessoes) || sessoes <= 0 || !frequencia) {
            showNotification('Preencha todos os campos corretamente!', true);
            return;
        }
        if (dataManager.getConfigArray('protocolos').some(p => p.nome === nome)) {
            showNotification('Este protocolo já existe!', true);
            return;
        }

        let protocolData = {
            nome,
            sessoes,
            frequencia
        };
        if (frequencia === 'mista') {
            const semanais = parseInt(document.getElementById('weeklyCount').value) || 0;
            const quinzenais = parseInt(document.getElementById('biweeklyCount').value) || 0;
            const mensais = parseInt(document.getElementById('monthlyCount').value) || 0;

            if (semanais + quinzenais + mensais !== sessoes) {
                showNotification('A soma das sessões deve ser igual ao total!', true);
                return;
            }
            protocolData = {
                ...protocolData,
                semanais,
                quinzenais,
                mensais
            };
        }
        await dataManager.addConfigItem('protocolos', protocolData);
                        if (typeof showNotification === 'function') showNotification('Protocolo salvo com sucesso!');
if (typeof refreshUI === 'function') refreshUI();
        if (typeof renderConfigItems === 'function') renderConfigItems();
if (typeof renderConfigItems === 'function') renderConfigItems();
        const pn = document.getElementById('protocolName'); if (pn) pn.focus();
document.getElementById('protocolForm').querySelectorAll('input, select').forEach(el => el.value = '');
        document.getElementById('mixedFrequencyOptions').classList.add('hidden');
    }

    window.addMedication = async () => {const nome = document.getElementById('medicationName').value.trim();
        const ref = document.getElementById('medicationRef').value.trim();
        const lote = document.getElementById('medicationLote').value.trim();
        const validade = document.getElementById('medicationValidade').value;

        if (!nome) {
            showNotification('Digite o nome da medicação!', true);
            return;
        }

        let displayName = nome;
        if (ref) displayName += ` Ref: ${ref}`;
        if (lote) displayName += ` Lote: ${lote}`;
        if (validade) {
            displayName += ` Val: ${new Date(validade).toLocaleDateString('pt-BR')}`;
        }

        if (dataManager.getConfigArray('medicacoes').some(med => med.displayName === displayName)) {
            showNotification('Esta medicação já existe!', true);
            return;
        }

        await dataManager.addConfigItem('medicacoes', { nome, ref, lote, validade, displayName, ativo: true });
                        if (typeof showNotification === 'function') showNotification('Medicação salva com sucesso!');
if (typeof refreshUI === 'function') refreshUI();
        if (typeof renderConfigItems === 'function') renderConfigItems();
if (typeof renderConfigItems === 'function') renderConfigItems();
        const medN = document.getElementById('medicationName'); if (medN) medN.focus();
document.getElementById('medicationForm').querySelectorAll('input').forEach(el => el.value = '');
    }

    window.closeConfigModal = () => {
        document.getElementById('configModal').classList.add('hidden');
    }

    window.addConfigItem = async () => {
        const input = document.getElementById('newItemInput');
        const nome = input.value.trim();
        if (!nome) {
            showNotification('Digite um nome válido!', true);
            return;
        }
        if (dataManager.getConfigArray(currentConfigType).some(item => item.nome === nome)) {
            showNotification('Este item já existe!', true);
            return;
        }

        await dataManager.addConfigItem(currentConfigType, {
            nome
        });
        input.value = '';
        // re-render imediato da lista
        if (typeof renderConfigItems === 'function') renderConfigItems();
        // mantém foco para cadastrar vários em sequência
        input.focus();
    }

    window.editConfigItem = async (id, newValue) => {
        const item = dataManager.getConfigItem(currentConfigType, id);
        if (!item || !newValue.trim()) {
            showNotification('Digite um nome válido!', true);
            return;
        }

        item.nome = newValue.trim();
        const updatedItems = { ...dataManager.data.configData[currentConfigType],
            [id]: item
        };

        // --- Start Instant UI Update ---
        // 1. Update local data cache
        dataManager.data.configData[currentConfigType] = updatedItems;

        // 2. Refresh all general dropdowns
        if (typeof updateAllConfigSelects === 'function') updateAllConfigSelects();

        // 3. Refresh dropdowns inside the session modal if it's open
        const sessionModal = document.getElementById('sessionModal');
        if (sessionModal && !sessionModal.classList.contains('hidden') && typeof renderSessionsList === 'function') {
            renderSessionsList();
        }
        
        // 4. Refresh the rest of the UI (like the config list itself)
        if (typeof refreshUI === 'function') refreshUI();
        // --- End Instant UI Update ---

        // Now, update the database in the background
        await dataManager.db.collection('config').doc(currentConfigType).set({
            items: updatedItems
        });
        
        showNotification('Item editado!');
    }

    window.toggleMedicationStatus = async (id, newStatus) => {
        await dataManager.updateMedicationStatus(id, newStatus);
        renderConfigItems();
    }

    window.deleteConfigItem = async (id) => {
        if (confirm('Excluir este item?')) {
            await dataManager.deleteConfigItem(currentConfigType, id);
        }
    }

    function renderConfigItems() {
        const container = document.getElementById('configItemsList');
        container.innerHTML = '';
        const items = dataManager.getConfigArray(currentConfigType);

        items.forEach(item => {
            const div = document.createElement('div');
            div.className = `flex items-center justify-between p-4 border rounded-lg shadow-sm ${item.ativo === false ? 'bg-gray-100 text-gray-500' : ''}`;
            if (currentConfigType === 'protocolos') {
                div.innerHTML = `<div><strong class="text-gray-800">${item.nome}</strong><br><small class="text-gray-600">${item.sessoes} sessões - ${item.frequencia}</small></div>`;
                div.innerHTML += `<button onclick="deleteConfigItem('${item.id}')" class="bg-red-500 text-white font-semibold px-4 py-2 rounded-lg hover:bg-red-600 transition-colors">Excluir</button>`;
            } else if (currentConfigType === 'medicacoes') {
                const statusText = item.ativo ? 'Ativa' : 'Inativa';
                const statusColor = item.ativo ? 'text-green-600' : 'text-red-600';
                const buttonText = item.ativo ? 'Desativar' : 'Ativar';
                const buttonClass = item.ativo ? 'bg-red-500 hover:bg-red-600' : 'bg-green-500 hover:bg-green-600';
                div.innerHTML = `
                    <div>
                        <strong class="text-gray-800">${item.displayName || item.nome}</strong> 
                        <span class="text-sm font-medium ${statusColor}">(${statusText})</span>
                    </div>
                    <button onclick="toggleMedicationStatus('${item.id}', ${!item.ativo})" class="text-white font-semibold px-4 py-2 rounded-lg text-sm ${buttonClass}">${buttonText}</button>
                `;
            } else {
                div.innerHTML = `<input type="text" value="${item.nome}" class="flex-1 px-4 py-2 border rounded-lg mr-4 focus:outline-none focus:ring-2 focus:ring-gold-500" oninput="this.value = capitalizeWords(this.value)" onblur="editConfigItem('${item.id}', this.value)" onkeypress="if(event.key==='Enter') editConfigItem('${item.id}', this.value)">`;
                div.innerHTML += `<button onclick="deleteConfigItem('${item.id}')" class="bg-red-500 text-white font-semibold px-4 py-2 rounded-lg hover:bg-red-600 transition-colors">Excluir</button>`;
            }

            container.appendChild(div);
        });
    }

    const _backupBtn = document.getElementById('backupBtn'); if (_backupBtn) _backupBtn.onclick = () => {
        const blob = new Blob([JSON.stringify(dataManager.data, null, 2)], {
            type: 'application/json'
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `tricomaster_backup_${new Date().toISOString().split('T')[0]}.json`;
        a.click();
        URL.revokeObjectURL(url);
        showNotification('Backup realizado!');
    };

    const _restoreBtn = document.getElementById('restoreBtn'); if (_restoreBtn) _restoreBtn.onclick = () => {
        document.getElementById('restoreFile').click();
    };

    const _restoreFile = document.getElementById('restoreFile'); if (_restoreFile) _restoreFile.onchange = (e) => {
        const file = e.target.files[0];
        if (file) {
            const reader = new FileReader();
            reader.onload = (e) => {
                try {
                    const data = JSON.parse(e.target.result);
                    if (data.pacientes && data.configData) {
                        localStorage.setItem('tricomaster_data', e.target.result);
                        window.location.reload();
                    } else {
                        showNotification('Arquivo de backup inválido!', true);
                    }
                } catch (error) {
                    showNotification('Arquivo inválido!', true);
                }
            };
            reader.readAsText(file);
        }
    };

    window.openReportForm = (type) => {
        let startDate, endDate;
        const today = new Date();

        const lastMonth = new Date();
        lastMonth.setMonth(lastMonth.getMonth() - 1);
        startDate = new Date(today.getFullYear(), today.getMonth(), 1).toISOString().split('T')[0];
        endDate = today.toISOString().split('T')[0];

        document.getElementById('reportStartDate').value = startDate;
        document.getElementById('reportEndDate').value = endDate;

        const titles = {
            sessoes: 'Relatório de Sessões',
            medicacoes: 'Relatório de Medicações',
            dashboard: 'Relatório Dashboard',
        };
        document.getElementById('reportFormTitle').textContent = titles[type];
        document.getElementById('sessionFilters').classList.toggle('hidden', type !== 'sessoes');

        document.getElementById('reportForm').classList.remove('hidden');
        populateReportFilters();
    }

    window.closeReportForm = () => {
        document.getElementById('reportForm').classList.add('hidden');
    }

    window.closeReportModal = () => {
        document.getElementById('reportModal').classList.add('hidden');
    }

    function populateReportFilters() {
        const populateSelect = (id, data, placeholder) => {
            const select = document.getElementById(id);
            select.innerHTML = `<option value="">${placeholder}</option>` + data.map(item => `<option value="${item.id}">${item.nome || item.displayName}</option>`).join('');
        };
        populateSelect('reportPaciente', dataManager.getPacientes(), 'Todos');
        populateSelect('reportMedico', dataManager.getConfigArray('medicos'), 'Todos');
        populateSelect('reportProfissional', dataManager.getConfigArray('profissionais'), 'Todos');
        populateSelect('reportProtocolo', dataManager.getConfigArray('protocolos'), 'Todos');
        populateSelect('reportProcedimento', dataManager.getConfigArray('procedimentos'), 'Todos');
    }

    window.generateReport = () => {
        const startDate = document.getElementById('reportStartDate').value;
        const endDate = document.getElementById('reportEndDate').value;
        const reportType = document.getElementById('reportFormTitle').textContent;

        if (!startDate || !endDate) {
            showNotification('Selecione as datas inicial e final!', true);
            return;
        }

        let reportContent = '';
        let reportFiltersHtml = '';

        const filters = {
            'Período': `${new Date(startDate + 'T00:00:00').toLocaleDateString('pt-BR')} a ${new Date(endDate + 'T00:00:00').toLocaleDateString('pt-BR')}`
        };

        if (reportType.includes('Sessões')) {
            const pacienteId = document.getElementById('reportPaciente').value;
            const medicoId = document.getElementById('reportMedico').value;
            const profissionalId = document.getElementById('reportProfissional').value;
            const protocoloId = document.getElementById('reportProtocolo').value;
            const tipo = document.getElementById('reportTipo').value;
            const procedimentoId = document.getElementById('reportProcedimento').value;
            const status = document.getElementById('reportStatus').value;
            const comQueda = document.getElementById('reportQueda').value;
            const precisaMedicacao = document.getElementById('reportMedicamentoNecessario').value;
            const reavaliacao = document.getElementById('reportReavaliacao').value;

            if (pacienteId) filters['Paciente'] = dataManager.getPacienteById(pacienteId)?.nome;
            if (medicoId) filters['Médico'] = dataManager.getConfigItem('medicos', medicoId)?.nome;
            if (profissionalId) filters['Profissional'] = dataManager.getConfigItem('profissionais', profissionalId)?.nome;
            if (protocoloId) filters['Protocolo'] = dataManager.getConfigItem('protocolos', protocoloId)?.nome;
            if (tipo) filters['Tipo'] = tipo;
            if (procedimentoId) filters['Procedimento'] = dataManager.getConfigItem('procedimentos', procedimentoId)?.nome;
            if (status) filters['Status'] = status;
            if (comQueda) filters['Com Queda'] = comQueda;
            if (precisaMedicacao) filters['Precisa de Medicação'] = precisaMedicacao;
            if (reavaliacao) filters['Reavaliação Agendada'] = reavaliacao;

            reportContent = generateSessionReport(startDate, endDate, filters);
        } else if (reportType.includes('Medicações')) {
            reportContent = generateMedicationReport(startDate, endDate, filters);
        } else if (reportType.includes('Dashboard')) {
            reportContent = generateDashboardReport(startDate, endDate, filters);
        }

        const filtersArray = Object.entries(filters).filter(([, value]) => value);
        const orderedFilters = [
            'Período', 'Paciente', 'Tipo', 'Protocolo', 'Procedimento', 'Profissional', 'Médico', 'Status', 'Com Queda', 'Precisa de Medicação', 'Reavaliação Agendada'
        ];

        const filtersInOrder = orderedFilters.map(key => {
            const filter = filtersArray.find(([k]) => k === key);
            return filter ? `<div><strong>${filter[0]}:</strong> ${filter[1]}</div>` : '';
        }).join('');


        document.getElementById('reportModalTitle').textContent = reportType;
        document.getElementById('modalReportContent').innerHTML = `
            <div class="mb-4 p-4 bg-gray-50 rounded-lg">
                <div class="report-filters-line">${filtersInOrder}</div>
            </div>
            ${reportContent}
        `;
        document.getElementById('reportModal').classList.remove('hidden');
        document.getElementById('reportForm').classList.add('hidden');
    }

    function generateSessionReport(startDate, endDate, filters) {
        const allSessions = dataManager.getPacientes().flatMap(p => p.cronograma.map(s => ({
            ...s,
            pacienteId: p.pacienteId,
            pacienteNome: p.nome,
            pacienteMedico: p.medico,
            pacienteProtocolo: p.protocolo,
            pacienteTipo: p.tipo
        })));

        const filteredSessions = allSessions.filter(session => {
            const paciente = dataManager.getPacienteById(session.pacienteId);
            const isReavaliacao = filters['Reavaliação Agendada'] === 'sim' ? paciente.dataReavaliacao : filters['Reavaliação Agendada'] === 'nao' ? !paciente.dataReavaliacao : true;

            return session.data >= startDate && session.data <= endDate &&
                (!filters['Paciente'] || session.pacienteNome === filters['Paciente']) &&
                (!filters['Médico'] || dataManager.getConfigItem('medicos', session.pacienteMedico)?.nome === filters['Médico']) &&
                (!filters['Profissional'] || dataManager.getConfigItem('profissionais', session.profissional)?.nome === filters['Profissional']) &&
                (!filters['Protocolo'] || dataManager.getConfigItem('protocolos', session.pacienteProtocolo)?.nome === filters['Protocolo']) &&
                (!filters['Tipo'] || session.pacienteTipo === filters['Tipo']) &&
                (!filters['Procedimento'] || dataManager.getConfigItem('procedimentos', session.procedimento)?.nome === filters['Procedimento']) &&
                (!filters['Status'] || session.status === filters['Status']) &&
                (!filters['Com Queda'] || session.queda_presente === filters['Com Queda']) &&
                (!filters['Precisa de Medicação'] || session.medicamento_necessario === filters['Precisa de Medicação']) &&
                isReavaliacao
        }).sort((a, b) => new Date(a.data + 'T00:00:00') - new Date(b.data + 'T00:00:00') || (a.horario || '').localeCompare(b.horario || ''));

        let tableRows = filteredSessions.map(session => `
            <tr>
                <td>${session.data ? new Date(session.data + 'T00:00:00').toLocaleDateString('pt-BR') : '-'}</td>
                <td>${session.horario || '-'}</td>
                <td>${session.pacienteNome}</td>
                <td>${session.pacienteTipo || '-'}</td>
                <td>${dataManager.getConfigItem('protocolos', session.pacienteProtocolo)?.nome || '-'}</td>
                <td>${dataManager.getConfigItem('procedimentos', session.procedimento)?.nome || '-'}</td>
                <td>${dataManager.getConfigItem('profissionais', session.profissional)?.nome || '-'}</td>
                <td>${dataManager.getConfigItem('medicos', session.pacienteMedico)?.nome || '-'}</td>
                <td>${session.status}</td>
                <td>${session.queda_presente || '-'}</td>
                <td>${session.medicamento_necessario || '-'}</td>
            </tr>
        `).join('');

        return `
            <div class="report-section">
                <p class="mb-4 text-sm font-medium"><strong>Total de sessões encontradas:</strong> ${filteredSessions.length}</p>
                <table class="report-table">
                    <thead>
                        <tr class="bg-gray-100">
                            <th>Data</th>
                            <th>Horário</th>
                            <th>Paciente</th>
                            <th>Tipo</th>
                            <th>Protocolo</th>
                            <th>Procedimento</th>
                            <th>Profissional</th>
                            <th>Médico</th>
                            <th>Status</th>
                            <th>Com Queda</th>
                            <th>Precisa de Medicação</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${tableRows}
                    </tbody>
                </table>
            </div>
        `;
    }

    function generateMedicationReport(startDate, endDate, filters) {
        const allSessions = dataManager.getPacientes().flatMap(p => p.cronograma.map(s => ({
            ...s,
            pacienteId: p.pacienteId,
            pacienteNome: p.nome,
            pacienteMedico: p.medico,
            pacienteProtocolo: p.protocolo,
            pacienteTipo: p.tipo
        })));

        const filteredSessions = allSessions.filter(session => {
            const paciente = dataManager.getPacienteById(session.pacienteId);
            const isReavaliacao = filters['Reavaliação Agendada'] === 'sim' ? paciente.dataReavaliacao : filters['Reavaliação Agendada'] === 'nao' ? !paciente.dataReavaliacao : true;
            return session.data >= startDate && session.data <= endDate &&
                (!filters['Paciente'] || session.pacienteNome === filters['Paciente']) &&
                (!filters['Médico'] || dataManager.getConfigItem('medicos', session.pacienteMedico)?.nome === filters['Médico']) &&
                (!filters['Profissional'] || dataManager.getConfigItem('profissionais', session.profissional)?.nome === filters['Profissional']) &&
                (!filters['Protocolo'] || dataManager.getConfigItem('protocolos', session.pacienteProtocolo)?.nome === filters['Protocolo']) &&
                (!filters['Tipo'] || session.pacienteTipo === filters['Tipo']) &&
                (!filters['Procedimento'] || dataManager.getConfigItem('procedimentos', session.procedimento)?.nome === filters['Procedimento']) &&
                (!filters['Status'] || session.status === filters['Status']) &&
                (!filters['Com Queda'] || session.queda_presente === filters['Com Queda']) &&
                (!filters['Precisa de Medicação'] || session.medicamento_necessario === filters['Precisa de Medicação']) &&
                isReavaliacao;
        });

        const medicationData = {};

        filteredSessions.forEach(session => {
            if (session.medicacoes) {
                session.medicacoes.forEach(medRef => {
                    const med = dataManager.getConfigItem('medicacoes', medRef.medicationId);
                    if (med) {
                        const key = med.id;
                        if (!medicationData[key]) {
                            medicationData[key] = {
                                nome: med.displayName || med.nome,
                                count: 0,
                                totalQuantity: 0
                            };
                        }
                        medicationData[key].count++;
                        medicationData[key].totalQuantity += medRef.quantidade || 0;
                    }
                });
            }
        });

        let tableRows = Object.entries(medicationData)
            .sort(([, a], [, b]) => b.count - a.count)
            .map(([medId, data]) => `
                <tr>
                    <td><strong>${data.nome}</strong></td>
                    <td class="text-center">${data.count}</td>
                    <td class="text-center">${data.totalQuantity}</td>
                </tr>
            `).join('');

        return `
            <div class="report-section">
                <p class="mb-4 text-sm font-medium"><strong>Total de medicações diferentes:</strong> ${Object.keys(medicationData).length}</p>

                <table class="report-table">
                    <thead>
                        <tr class="bg-gray-100">
                            <th>Medicação</th>
                            <th>Qtd Utilizada</th>
                            <th>Quantidade Total</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${tableRows}
                    </tbody>
                </table>
            </div>
        `;
    }

    function generateDashboardReport(startDate, endDate, filters) {
        const allSessions = dataManager.getPacientes().flatMap(p => p.cronograma);
        const filteredSessions = allSessions.filter(session => session.data >= startDate && session.data <= endDate);
        const finalizadasSessions = filteredSessions.filter(s => s.status === 'finalizada');
        const uniquePatients = new Set(filteredSessions.map(s => s.pacienteId)).size;

        const allPatients = dataManager.getPacientes();
        const totalPacientes = allPatients.length;
        const patientsInTreatment = allPatients.filter(p => p.status !== 'finalizado').length;
        const sessionsCompleted = allPatients.flatMap(p => p.cronograma).filter(s => s.status === 'finalizada').length;
        const reavaliacaoPending = allPatients.filter(p => p.status === 'finalizado' && !p.dataReavaliacao).length;
        const overdue = allPatients.flatMap(p => p.cronograma).filter(s => new Date(s.data) < new Date() && s.status !== 'finalizada' && s.status !== 'reavaliacao').length;

        return `
            <div class="report-section">
                <p class="mb-4 text-sm font-medium"><strong>Período:</strong> ${new Date(startDate + 'T00:00:00').toLocaleDateString('pt-BR')} a ${new Date(endDate + 'T00:00:00').toLocaleDateString('pt-BR')}</p>
                <table class="report-table">
                    <thead>
                        <tr class="bg-gray-100">
                            <th>Indicador</th>
                            <th>Valor</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr><td>Total de Pacientes</td><td>${totalPacientes}</td></tr>
                        <tr><td>Pacientes em Tratamento</td><td>${patientsInTreatment}</td></tr>
                        <tr><td>Sessões Finalizadas</td><td>${sessionsCompleted}</td></tr>
                        <tr><td>Reavaliação Pendente</td><td>${reavaliacaoPending}</td></tr>
                        <tr><td>Sessões Atrasadas</td><td>${overdue}</td></tr>
                        <tr><td>Sessões do Período</td><td>${filteredSessions.length}</td></tr>
                        <tr><td>Sessões Finalizadas no Período</td><td>${finalizadasSessions.length}</td></tr>
                        <tr><td>Taxa de Comparecimento no Período</td><td>${filteredSessions.length > 0 ? Math.round((finalizadasSessions.length / filteredSessions.length) * 100) : 0}%</td></tr>
                        <tr><td>Pacientes Únicos Atendidos no Período</td><td>${uniquePatients}</td></tr>
                    </tbody>
                </table>
            </div>
        `;
    }

    function printReportContent() {
        const printContent = document.getElementById('modalReportContent').innerHTML;
        const reportTitle = document.getElementById('reportModalTitle').textContent;

        const printWindow = window.open('', '_blank');
        printWindow.document.write(`
            <html>
                <head>
                    <title>${reportTitle}</title>
                    <style>
                        body { font-family: 'Inter', sans-serif; margin: 15px; line-height: 1.2; color: #333; font-size: 8px; }
                        .header { text-align: center; border-bottom: 1px solid #333; padding-bottom: 8px; margin-bottom: 15px; }
                        .header h1 { color: #013425; margin-bottom: 3px; font-size: 14px; }
                        .date { color: #6B7281; font-size: 8px; }
                        .report-section { margin-bottom: 15px; page-break-inside: avoid; }
                        h2, h3 { color: #1F2937; border-bottom: 1px solid #e5e7eb; padding-bottom: 3px; font-size: 12px; }
                        .report-table { width: 100%; border-collapse: collapse; margin-top: 8px; }
                        .report-table th, .report-table td { border: 1px solid #d1d5db; padding: 3px; text-align: left; font-size: 7px; }
                        .report-table th { background-color: #f3f4f6; font-weight: bold; }
                        .report-filters-line { font-size: 7px; display: flex; flex-wrap: nowrap; justify-content: space-between; overflow: hidden; white-space: nowrap; margin-bottom: 5px; }
                        .report-filters-line strong { font-weight: bold; }
                        .report-filters-line > div { margin-right: 10px; flex-shrink: 0; }
                    </style>
                </head>
                <body>
                    <div class="header">
                        <h1>${reportTitle}</h1>
                        <p class="date">Relatório gerado em: ${new Date().toLocaleString('pt-BR')}</p>
                    </div>
                    ${printContent}
                </body>
            </html>
        `);
        printWindow.document.close();
        printWindow.print();
    }

    function exportToExcel() {
        const reportContent = document.getElementById('modalReportContent');
        const reportTitle = document.getElementById('reportModalTitle').textContent;
        const tables = reportContent.querySelectorAll('table');
        if (tables.length === 0) {
            showNotification('Nenhuma tabela encontrada para exportar!', true);
            return;
        }

        let csvContent = '\uFEFF';

        const filterDiv = reportContent.querySelector('.report-filters-line');
        if (filterDiv) {
            const filters = Array.from(filterDiv.children).map(div => {
                const parts = div.textContent.split(':');
                const key = parts[0].trim();
                const value = parts[1].trim();
                return `"${key}";"${value}"`;
            }).join('\n');
            csvContent += filters + '\n\n';
        }

        tables.forEach(table => {
            const rows = table.querySelectorAll('tr');
            const headers = Array.from(rows[0].querySelectorAll('th')).map(th => `"${th.textContent.trim().replace(/"/g, '""')}"`).join(';');
            csvContent += headers + '\n';
            for (let i = 1; i < rows.length; i++) {
                const cells = rows[i].querySelectorAll('td');
                const rowData = Array.from(cells).map(cell => {
                    let cellText = cell.textContent.trim().replace(/"/g, '""');
                    cellText = cellText.replace(/\n/g, ' ').replace(/\s+/g, ' ');
                    return `"${cellText}"`;
                }).join(';');
                csvContent += rowData + '\n';
            }
            csvContent += '\n';
        });

        const blob = new Blob([csvContent], {
            type: 'text/csv;charset=utf-8;'
        });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `${reportTitle.replace(/\s+/g, '_')}_${new Date().toISOString().split('T')[0]}.csv`;
        link.style.visibility = 'hidden';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(link.href);
        showNotification('Relatório exportado para Excel!');
    }


    
// === Atualiza todos os dropdowns que dependem de Configurações ===
function updateAllConfigSelects() {
    try {
        const cfg = (dataManager && dataManager.data && dataManager.data.configData) ? dataManager.data.configData : {};
        const medicos = cfg.medicos || {};
        const profissionais = cfg.profissionais || {};
        const procedimentos = cfg.procedimentos || {};
        const protocolos = cfg.protocolos || {};
        const medicacoes = cfg.medicacoes || {};

        // Helper para popular um <select>
        function fillSelect(sel, itemsObj, {placeholder='Selecione', includeEmpty=true, mapDisplay=(v)=>v.nome || v.displayName || v}={}) {
            if (!sel) return;
            const prev = sel.value;
            sel.innerHTML = '';
            if (includeEmpty) {
                const opt0 = document.createElement('option');
                opt0.value = '';
                opt0.textContent = placeholder;
                sel.appendChild(opt0);
            }
            Object.values(itemsObj).forEach(item => {
                const opt = document.createElement('option');
                const id = item.id || item.nome || item.displayName || '';
                opt.value = id;
                opt.textContent = mapDisplay(item);
                sel.appendChild(opt);
            });
            // tenta manter seleção anterior, se existir
            if (prev && Array.from(sel.options).some(o => o.value === prev)) {
                sel.value = prev;
            }
        }

        // Paciente - Cadastros
        fillSelect(document.getElementById('medicoInput'), medicos, { placeholder: 'Selecione o médico', mapDisplay: (i)=> i.nome || i.displayName || '' });
        fillSelect(document.getElementById('protocoloInput'), protocolos, { placeholder: 'Selecione o protocolo', mapDisplay: (i)=> i.nome || i.displayName || '' });
        // Se existirem selects de profissional/procedimento no cadastro (id hipotético)
        const profIn = document.getElementById('profissionalInput');
        if (profIn) fillSelect(profIn, profissionais, { placeholder: 'Selecione o profissional', mapDisplay: (i)=> i.nome || i.displayName || '' });
        const procIn = document.getElementById('procedimentoInput');
        if (procIn) fillSelect(procIn, procedimentos, { placeholder: 'Selecione o procedimento', mapDisplay: (i)=> i.nome || i.displayName || '' });

        // Relatórios - Filtros
        fillSelect(document.getElementById('reportMedico'), medicos, { placeholder: 'Todos', mapDisplay: (i)=> i.nome || i.displayName || '' });
        fillSelect(document.getElementById('reportProfissional'), profissionais, { placeholder: 'Todos', mapDisplay: (i)=> i.nome || i.displayName || '' });
        fillSelect(document.getElementById('reportProcedimento'), procedimentos, { placeholder: 'Todos', mapDisplay: (i)=> i.nome || i.displayName || '' });
        fillSelect(document.getElementById('reportProtocolo'), protocolos, { placeholder: 'Todos', mapDisplay: (i)=> i.nome || i.displayName || '' });

        // Caso exista algum select para medicações em outra parte (id hipotético)
        const medSel = document.getElementById('medicacaoInput');
        if (medSel) fillSelect(medSel, medicacoes, { placeholder: 'Selecione a medicação', mapDisplay: (i)=> i.nome || i.displayName || '' });

    } catch (e) {
        console.warn('Falha ao atualizar dropdowns de configuração:', e);
    }
}

function capitalizeWords(str) {
        return str.replace(/\b\w/g, l => l.toUpperCase());
    }

    function clearForm() {
        document.getElementById('nomeInput').value = '';
        document.getElementById('medicoInput').value = '';
        document.getElementById('protocoloInput').value = '';
        document.getElementById('tipoInput').value = '';
        document.getElementById('inicioInput').value = new Date().toISOString().split('T')[0];
    }

    function generateSchedule(startDate, protocolo) {
        const cronograma = [];
        let currentDate = new Date(startDate + 'T00:00:00');

        const addSession = () => ({
            sessionId: generateUUID(),
            data: currentDate.toISOString().split('T')[0],
            status: 'agendada',
            horario: '',
            profissional: '',
            procedimento: '',
            medicacoes: []
        });

        if (protocolo.frequencia === 'semanal') {
            for (let i = 0; i < protocolo.sessoes; i++) {
                cronograma.push(addSession());
                currentDate.setDate(currentDate.getDate() + 7);
            }
        } else if (protocolo.frequencia === 'quinzenal') {
            for (let i = 0; i < protocolo.sessoes; i++) {
                cronograma.push(addSession());
                currentDate.setDate(currentDate.getDate() + 14);
            }
        } else if (protocolo.frequencia === 'mensal') {
            for (let i = 0; i < protocolo.sessoes; i++) {
                cronograma.push(addSession());
                currentDate.setMonth(currentDate.getMonth() + 1);
            }
        } else if (protocolo.frequencia === 'mista') {
            for (let i = 0; i < (protocolo.semanais || 0); i++) {
                cronograma.push(addSession());
                currentDate.setDate(currentDate.getDate() + 7);
            }
            for (let i = 0; i < (protocolo.quinzenais || 0); i++) {
                cronograma.push(addSession());
                currentDate.setDate(currentDate.getDate() + 14);
            }
            for (let i = 0; i < (protocolo.mensais || 0); i++) {
                cronograma.push(addSession());
                currentDate.setMonth(currentDate.getMonth() + 1);
            }
        }
        return cronograma;
    }

    window.showOverdueSessions = () => {
        const today = new Date();
        const todayStr = today.toISOString().split('T')[0];
        const overdueSessions = dataManager.getPacientes().flatMap(p => p.cronograma.map(s => ({
            ...s,
            pacienteId: p.pacienteId,
            pacienteNome: p.nome,
            pacienteProtocolo: p.protocolo,
            pacienteTipo: p.tipo
        })))
            .filter(s => {
                const sessionDate = new Date(s.data + 'T00:00:00');
                const todayMidnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
                const isOverdue = sessionDate < todayMidnight;
                const isNotFinalized = s.status !== 'finalizada' && s.status !== 'reavaliacao';
                return isOverdue && isNotFinalized;
            })
            .sort((a, b) => new Date(a.data + 'T00:00:00') - new Date(b.data + 'T00:00:00'));

        const modal = document.createElement('div');
        modal.className = 'fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 no-print';

        let tableRows = '';
        if (overdueSessions.length > 0) {
            tableRows = overdueSessions.map(item => {
                const daysLate = Math.floor((new Date(today.getFullYear(), today.getMonth(), today.getDate()) - new Date(item.data + 'T00:00:00')) / (1000 * 60 * 60 * 24));
                return `
                    <div class="p-4 border border-red-200 rounded-lg bg-red-50 flex justify-between items-center shadow-sm">
                        <div>
                            <strong class="text-red-800 text-lg">${item.pacienteNome}</strong><br>
                            <small class="text-red-600">📅 ${new Date(item.data + 'T00:00:00').toLocaleDateString('pt-BR')} • ⏰ ${item.horario || 'Sem horário'} • 👤 ${dataManager.getConfigItem('profissionais', item.profissional)?.nome || 'Não definido'}</small><br>
                            <small class="text-red-700 font-semibold mt-1 block">⚠️ ${daysLate} dias de atraso</small>
                        </div>
                    </div>
                `;
            }).join('');
        }

        modal.innerHTML = `
            <div class="bg-white rounded-lg p-6 max-w-xl w-full mx-4 max-h-96 overflow-y-auto shadow-2xl">
                <div class="flex justify-between items-center mb-4">
                    <h2 class="text-xl font-bold text-red-600">🚨 Sessões Atrasadas</h2>
                    <div class="space-x-2">
                        <button onclick="printOverdueList()" class="bg-gold-500 text-white font-semibold px-4 py-2 rounded-lg hover:bg-gold-600 transition-colors">🖨️ Imprimir</button>
                        <button onclick="this.closest('.fixed').remove()" class="text-gray-400 hover:text-gray-600 text-3xl font-light">×</button>
                    </div>
                </div>
                <div id="overdueContent">
                    ${overdueSessions.length === 0 ?
                '<p class="text-gray-500 text-center py-4">✅ Nenhuma sessão atrasada!</p>' :
                `<div class="mb-4">
                        <p class="text-sm text-gray-600 font-medium">Total: ${overdueSessions.length} sessões atrasadas</p>
                    </div>
                    <div class="space-y-3">
                        ${tableRows}
                    </div>`}
                </div>
            </div>
        `;
        document.body.appendChild(modal);
    }

    window.showReavaliacaoModal = () => {
        const pacientesReavaliacao = dataManager.getPacientes().filter(p => p.status === 'finalizado' && !p.dataReavaliacao);

        const modal = document.getElementById('reavaliacaoModal');
        const list = document.getElementById('reavaliacaoList');
        list.innerHTML = '';

        if (pacientesReavaliacao.length > 0) {
            list.innerHTML = pacientesReavaliacao.map(p => {
                const ultimaSessaoDate = p.dataUltimaSessao ? new Date(p.dataUltimaSessao + 'T00:00:00').toLocaleDateString('pt-BR') : 'N/A';
                return `
                    <div class="p-4 border border-yellow-200 rounded-lg bg-yellow-50 shadow-sm">
                        <strong class="text-yellow-800 text-lg">${p.nome}</strong><br>
                        <small class="text-yellow-600 font-medium">Última sessão: ${ultimaSessaoDate}</small>
                    </div>
                `;
            }).join('');
        } else {
            list.innerHTML = '<p class="text-gray-500 text-center py-4">✅ Nenhum paciente com reavaliação pendente.</p>';
        }
        modal.classList.remove('hidden');
    }


    window.printOverdueList = () => {
        const content = document.getElementById('overdueContent').innerHTML;
        const printWindow = window.open('', '_blank');
        printWindow.document.write(`
            <html>
                <head>
                    <title>Sessões Atrasadas - TricoMaster Pro</title>
                    <style>
                        body { font-family: 'Inter', sans-serif; margin: 20px; font-size: 10px; }
                        h1 { color: #dc2626; font-size: 16px; margin-bottom: 10px; }
                        h3 { font-size: 12px; margin-bottom: 8px; }
                        .overdue-item { border: 1px solid #fecaca; background: #fef2f2; padding: 12px; margin-bottom: 8px; border-radius: 4px; }
                        .patient-name { font-weight: bold; color: #991b1b; }
                        .details { color: #dc2626; font-size: 12px; }
                        .days-late { color: #7f1d1d; font-weight: bold; }
                    </style>
                </head>
                <body>
                    <h1>🚨 TricoMaster Pro - Sessões Atrasadas</h1>
                    <p>Relatório gerado em: ${new Date().toLocaleString('pt-BR')}</p>
                    ${content}
                </body>
            </html>
        `);
        printWindow.document.close();
        printWindow.print();
    }

    window.printTreatmentSummary = () => {
        const paciente = dataManager.getPacienteById(currentPatientId);
        if (!paciente) return;
        const finalizadas = (paciente.cronograma || []).filter(s => s.status === 'finalizada').length;
        const medicationStats = {};
        (paciente.cronograma || []).forEach(sessao => {
            (sessao.medicacoes || []).forEach(medRef => {
                const med = dataManager.getConfigItem('medicacoes', medRef.medicationId);
                if (med) {
                    const medName = med.displayName || med.nome;
                    if (!medicationStats[medName]) medicationStats[medName] = {
                        totalUses: 0,
                        totalQuantity: 0
                    };
                    medicationStats[medName].totalUses++;
                    medicationStats[medName].totalQuantity += medRef.quantidade || 0;
                }
            });
        });
        const medico = dataManager.getConfigItem('medicos', paciente.medico)?.nome || 'N/A';
        const protocolo = dataManager.getConfigItem('protocolos', paciente.protocolo)?.nome || 'N/A';

        let content = `
            <div class="header"><h1>TricoMaster Pro - Resumo do Tratamento</h1><p class="date">Relatório gerado em: ${new Date().toLocaleString('pt-BR')}</p></div>

            <div class="summary-container">
                <div class="patient-info">
                    <h2>Dados do Paciente</h2>
                    <table class="info-table">
                        <tr><td><strong>Nome:</strong></td><td>${paciente.nome}</td></tr>
                        <tr><td><strong>Médico:</strong></td><td>${medico}</td></tr>
                        <tr><td><strong>Tipo:</strong></td><td>${paciente.tipo}</td></tr>
                        <tr><td><strong>Protocolo:</strong></td><td>${protocolo}</td></tr>
                        <tr><td><strong>Início:</strong></td><td>${new Date(paciente.inicio + 'T00:00:00').toLocaleDateString('pt-BR')}</td></tr>
                        <tr><td><strong>Status:</strong></td><td>${paciente.status || 'ativo'}</td></tr>
                        <tr><td><strong>Progresso:</strong></td><td>${finalizadas}/${paciente.totalSessoes} sessões finalizadas (${Math.round((finalizadas/paciente.totalSessoes)*100)}%)</td></tr>
                    </table>
                </div>

                ${Object.keys(medicationStats).length > 0 ? `
                <div class="medication-summary">
                    <h2>Resumo de Medicações Utilizadas</h2>
                    <table class="medication-table">
                        <thead><tr><th>Medicação</th><th>Qtd Utilizada</th><th>Quantidade Total</th></tr></thead>
                        <tbody>
                            ${Object.entries(medicationStats).sort(([, a], [, b]) => b.totalUses - a.totalUses).map(([medName, stats]) => `
                                <tr><td>${medName}</td><td>${stats.totalUses}</td><td>${stats.totalQuantity}</td></tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>` : ''}
            </div>

            <div class="sessions-section">
                <h3>Histórico de Sessões</h3>
                <table class="sessions-table">
                    <thead><tr><th>Sessão</th><th>Data</th><th>Profissional</th><th>Procedimento</th><th>Medicações</th></tr></thead>
                    <tbody>
                        ${(paciente.cronograma || []).map((sessao, index) => {
                            const profissional = dataManager.getConfigItem('profissionais', sessao.profissional)?.nome || '-';
                            const procedimento = dataManager.getConfigItem('procedimentos', sessao.procedimento)?.nome || '-';
                            const medicacoes = (sessao.medicacoes || []).length > 0 ? sessao.medicacoes.map(medRef => `${dataManager.getConfigItem('medicacoes', medRef.medicationId)?.displayName || 'Desconhecido'} (Qtd: ${medRef.quantidade || 'N/A'})`).join(', ') : '-';
                            return `
                                <tr>
                                    <td>${index + 1}</td><td>${sessao.data ? new Date(sessao.data + 'T00:00:00').toLocaleDateString('pt-BR') : '-'}</td>
                                    <td>${profissional}</td><td>${procedimento}</td><td>${medicacoes}</td>
                                </tr>`;
                        }).join('')}
                    </tbody>
                </table>
            </div>`;

        const printWindow = window.open('', '_blank');
        printWindow.document.write(`<html><head><title>Resumo do Tratamento - ${paciente.nome}</title><style>
            body { font-family: 'Inter', sans-serif; margin: 15px; line-height: 1.2; color: #333; font-size: 8px; }
            .header { text-align: center; border-bottom: 1px solid #333; padding-bottom: 8px; margin-bottom: 15px; }
            .header h1 { color: #013425; margin-bottom: 3px; font-size: 14px; }
            .date { color: #6B7281; font-size: 8px; }
            .summary-container { display: flex; flex-wrap: wrap; gap: 15px; margin-bottom: 15px; }
            .patient-info, .medication-summary { flex: 1; min-width: 300px; page-break-inside: avoid; }
            h2, h3 { color: #1F2937; border-bottom: 1px solid #e5e7eb; padding-bottom: 3px; font-size: 12px; }
            .info-table, .medication-table { width: 100%; border-collapse: collapse; margin-top: 10px; }
            .info-table td:first-child { width: 120px; background-color: #f9fafb; }
            .medication-table th { background-color: #f3f4f6; font-weight: bold; font-size: 8px; color: #000; }
            .sessions-section { clear: both; page-break-inside: avoid; }
            .sessions-table th, .sessions-table td { border: none; padding: 3px; text-align: left; font-size: 7px; border-bottom: 1px solid #d1d5db; }
            .sessions-table th { background-color: #f3f4f6; font-weight: bold; font-size: 8px; color: #000; }
            </style></head><body>${content}</body></html>`);
        printWindow.document.close();
        printWindow.print();
    }
    // Torna funções acessíveis via onclick no HTML
    if (typeof printReportContent === 'function') window.printReportContent = printReportContent;
    if (typeof exportToExcel === 'function') window.exportToExcel = exportToExcel;
    if (typeof capitalizeWords === 'function') window.capitalizeWords = capitalizeWords;
    refreshUI();
    clearForm();
    __cleanupSampleMedication();
});



// Botões "Salvar e adicionar outro"
window.addProtocolAndAnother = async () => {
    await window.addProtocol();
    if (typeof showNotification === 'function') showNotification('Protocolo salvo com sucesso!');
    // Feedback visual opcional no primeiro campo
    const pn = document.getElementById('protocolName');
    if (pn) {
        pn.classList.add('ring-2', 'ring-emerald-500');
        setTimeout(() => pn.classList.remove('ring-2', 'ring-emerald-500'), 800);
        pn.focus();
    }
    if (typeof refreshUI === 'function') refreshUI();
    if (typeof renderConfigItems === 'function') renderConfigItems();
};

window.addMedicationAndAnother = async () => {
    await window.addMedication();
    if (typeof showNotification === 'function') showNotification('Medicação salva com sucesso!');
    const medN = document.getElementById('medicationName');
    if (medN) {
        medN.classList.add('ring-2', 'ring-emerald-500');
        setTimeout(() => medN.classList.remove('ring-2', 'ring-emerald-500'), 800);
        medN.focus();
    }
    if (typeof refreshUI === 'function') refreshUI();
    if (typeof renderConfigItems === 'function') renderConfigItems();
};


// Remover a medicação de teste "Eee / eeee / 02/09/2025" uma única vez
async function __cleanupSampleMedication() {
    try {
        if (localStorage.getItem('__tm_cleanup_eee_done') === '1') return;
        const meds = (dataManager && dataManager.data && dataManager.data.configData && dataManager.data.configData.medicacoes) ? dataManager.data.configData.medicacoes : {};
        let changed = false;
        const newItems = { ...meds };
        for (const [id, m] of Object.entries(meds)) {
            const nome = (m.nome || '').trim().toLowerCase();
            const ref = (m.ref || '').trim().toLowerCase();
            const lote = (m.lote || '').trim().toLowerCase();
            const val = (m.validade || '').trim();
            const display = (m.displayName || '');
            if ((nome === 'eee' && ref === 'eeee') || (display.includes('Eee') && display.includes('Ref: eeee'))) {
                delete newItems[id];
                changed = true;
            }
        }
        if (changed) {
            await dataManager.db.collection('config').doc('medicacoes').set({ items: newItems }, { merge: true });
            dataManager.data.configData.medicacoes = newItems;
            if (typeof refreshUI === 'function') refreshUI();
            if (typeof updateAllConfigSelects === 'function') updateAllConfigSelects();
            if (typeof showNotification === 'function') showNotification('A medicação de teste "Eee" foi removida.');
        }
        localStorage.setItem('__tm_cleanup_eee_done', '1');
    } catch (e) {
        console.warn('Falha ao limpar medicação de teste:', e);
    }
}