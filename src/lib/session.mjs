import { API_URL } from '../config.mjs'

const ERREUR_SERVEUR = 'Erreur de connexion au serveur.'
const IDENTIFIANTS_INVALIDES = 'Identifiants invalides.'
// Refus dont le message de l'API s'affiche tel quel
const REFUS_RECONNUS = ['compte-desactive', 'mot-de-passe-fuite']

// Une API qui accepte la connexion sans répondre laisserait la fenêtre vide jusqu'au délai du navigateur :
// au-delà, l'appel échoue comme une panne réseau (erreur, sans déconnexion)
export const DELAI_API_MS = 10_000
const expiration = () => AbortSignal.timeout(DELAI_API_MS)

// Le jeton de renouvellement est à usage unique : deux renouvellements simultanés feraient échouer le second,
// qui déconnecterait l'utilisateur. Les requêtes qui reçoivent un 401 en même temps attendent donc le même
let renouvellementEnCours = null

// Change à chaque fin de session : une requête commencée avant n'écrit plus de jetons, n'efface pas une session
// ouverte depuis, et rend « non connecté » (sauf si le corps de sa réponse est déjà en cours de lecture)
let numeroSession = 0

/** Message d'un refus 429, avec l'attente de son en-tête Retry-After (secondes), en minutes arrondies au-dessus. */
function tropDeTentatives(reponse) {
  const secondes = Number(reponse.headers.get('Retry-After') ?? '')
  if (!Number.isFinite(secondes) || secondes <= 0) return 'Trop de tentatives de connexion. Réessayez plus tard.'
  const minutes = Math.ceil(secondes / 60)
  return `Trop de tentatives de connexion. Réessayez ${minutes === 1 ? 'dans une minute' : `dans ${minutes} minutes`}.`
}

/**
 * @returns {Promise<{ ok: true } | { ok: false, message: string }>}
 */
export async function connecter(login, motDePasse) {
  let reponse
  try {
    reponse = await fetch(`${API_URL}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ login, password: motDePasse }),
      signal: expiration(),
    })
  } catch {
    return { ok: false, message: ERREUR_SERVEUR }
  }
  if (reponse.status >= 500) return { ok: false, message: ERREUR_SERVEUR }
  // Le message de l'API est en anglais
  if (reponse.status === 429) return { ok: false, message: tropDeTentatives(reponse) }

  const donnees = await reponse.json().catch(() => ({}))
  if (reponse.ok && donnees.token) {
    await chrome.storage.local.set({ jeton: donnees.token, jetonRenouvellement: donnees.refresh_token ?? null })
    return { ok: true }
  }
  const message = REFUS_RECONNUS.includes(donnees.type) && typeof donnees.message === 'string'
    ? donnees.message
    : IDENTIFIANTS_INVALIDES
  return { ok: false, message }
}

/** Session présente, sans appel à l'API. */
export async function estConnecte() {
  const { jeton } = await chrome.storage.local.get('jeton')
  return Boolean(jeton)
}

let apresDeconnexion = async () => {}

/**
 * Ce qui doit suivre toute fin de session, demandée ou due à un renouvellement refusé : l'arrière-plan y retire
 * le surlignage et désactive les onglets, pour que la liste d'un utilisateur ne serve jamais à un autre.
 */
export function surDeconnexion(action) {
  apresDeconnexion = action
}

function effacerSession() {
  numeroSession += 1
  renouvellementEnCours = null
  return chrome.storage.local.remove(['jeton', 'jetonRenouvellement'])
}

async function terminerSession() {
  await effacerSession()
  await apresDeconnexion()
}

/** Déconnexion demandée : immédiate dans le navigateur, la session est ensuite fermée sur l'API sans être attendue. */
export async function deconnecter() {
  // Lecture demandée et session effacée sans attente entre les deux : aucun renouvellement ne peut commencer ni
  // finir entre-temps avec une clé que la fermeture ne connaîtrait pas
  const enCours = renouvellementEnCours
  const lecture = chrome.storage.local.get('jetonRenouvellement')
  await effacerSession()
  const { jetonRenouvellement } = await lecture
  // Avant le nettoyage des onglets, qu'une page bloquée peut retenir sans fin. Limite acceptée : la fenêtre attend
  // alors aussi, et les onglets suivants gardent leur surlignage
  if (jetonRenouvellement) fermerSurApi(jetonRenouvellement, enCours)
  await apresDeconnexion()
}

/**
 * Renouvelle la clé avant de l'invalider : l'API ne repère une clé déjà utilisée par une copie, et ne coupe la
 * session de celle-ci, qu'au renouvellement. Un échec est ignoré : la session finit alors seule sur l'API.
 */
async function fermerSurApi(jetonRenouvellement, enCours) {
  try {
    // undefined : aucun renouvellement en cours, ou échoué sans refus de l'API ; null : refusé, plus de clé à invalider
    let jetons = await enCours?.catch(() => undefined)
    if (jetons === undefined) jetons = await demanderJetons(jetonRenouvellement)
    if (jetons) await invalider(jetons.jetonRenouvellement)
  } catch {
    // API injoignable
  }
}

async function invalider(jetonRenouvellement) {
  try {
    await envoyerJeton('/token/invalidate', jetonRenouvellement)
  } catch {
    // Limite acceptée : la session reste ouverte sur l'API jusqu'à son expiration, avec une clé que le navigateur
    // ne garde plus
  }
}

/**
 * Requête GET authentifiée, renouvelée une fois si le jeton a expiré.
 *
 * @returns {Promise<Response | null>} null si l'utilisateur n'est pas (ou plus) connecté
 */
export async function requete(chemin) {
  const numero = numeroSession
  try {
    const { jeton } = await chrome.storage.local.get('jeton')
    if (!jeton) return null

    const reponse = await appeler(chemin, jeton)
    if (numero !== numeroSession) return null
    if (reponse.status !== 401) return reponse

    const jetons = await renouveler()
    if (!jetons || numero !== numeroSession) return null
    const nouvelleReponse = await appeler(chemin, jetons.jeton)
    if (numero !== numeroSession) return null
    if (nouvelleReponse.status === 401) {
      await effacerSession()
      // Sans nouveau renouvellement : cette clé vient d'être obtenue
      invalider(jetons.jetonRenouvellement)
      await apresDeconnexion()
      return null
    }
    return nouvelleReponse
  } catch (erreur) {
    if (numero !== numeroSession) return null
    throw erreur
  }
}

/**
 * @returns {Promise<{ login: string, total: number } | null>} null si l'utilisateur n'est pas connecté
 */
export async function utilisateur() {
  const reponse = await requete('/me')
  if (!reponse) return null
  if (!reponse.ok) throw new Error(`GET /me : ${reponse.status}`)
  const donnees = await reponse.json()
  return { login: donnees.username, total: donnees.total }
}

function appeler(chemin, jeton) {
  return fetch(`${API_URL}${chemin}`, {
    headers: { Authorization: `Bearer ${jeton}`, Accept: 'application/json' },
    signal: expiration(),
  })
}

function envoyerJeton(chemin, jetonRenouvellement) {
  return fetch(`${API_URL}${chemin}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ refresh_token: jetonRenouvellement }),
    signal: expiration(),
  })
}

/**
 * Une panne réseau ou une API en erreur (5xx) lève une erreur : la session est peut-être encore valable.
 *
 * @returns {Promise<{ jeton: string, jetonRenouvellement: string } | null>} null si l'API refuse
 */
async function demanderJetons(jetonRenouvellement) {
  const reponse = await envoyerJeton('/token/refresh', jetonRenouvellement)
  if (reponse.status >= 500) throw new Error(`POST /token/refresh : ${reponse.status}`)
  const donnees = reponse.ok ? await reponse.json().catch(() => ({})) : {}
  // L'ancien jeton de renouvellement vient d'être consommé : sans le nouveau, la session ne pourrait plus se
  // prolonger, la réponse vaut donc un refus
  if (!donnees.token || !donnees.refresh_token) return null
  return { jeton: donnees.token, jetonRenouvellement: donnees.refresh_token }
}

function renouveler() {
  if (renouvellementEnCours) return renouvellementEnCours
  const numero = numeroSession
  const renouvellement = (async () => {
    try {
      const { jetonRenouvellement } = await chrome.storage.local.get('jetonRenouvellement')
      const jetons = jetonRenouvellement ? await demanderJetons(jetonRenouvellement) : null
      if (numero === numeroSession) {
        if (jetons) await chrome.storage.local.set(jetons)
        else await terminerSession()
      }
      return jetons
    } finally {
      if (renouvellementEnCours === renouvellement) renouvellementEnCours = null
    }
  })()
  renouvellementEnCours = renouvellement
  return renouvellement
}
