import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_URL } from '../src/config.mjs'
import { DELAI_API_MS, connecter, deconnecter, requete, utilisateur } from '../src/lib/session.mjs'
import { reponse, simulerChrome } from './chrome-simule.js'

let chrome
let fetch

beforeEach(() => {
  chrome = simulerChrome()
  fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const connecte = (jeton = 'jeton-1', jetonRenouvellement = 'renouvellement-1') =>
  Object.assign(chrome.storage.local.donnees, { jeton, jetonRenouvellement })

describe('connexion (règles « extension - connexion » 1 et 2)', () => {
  it('envoie le login et le mot de passe à POST /login et garde les deux jetons', async () => {
    fetch.mockResolvedValueOnce(reponse(200, { token: 'jeton-1', refresh_token: 'renouvellement-1' }))

    expect(await connecter('lecteur', 'secret')).toEqual({ ok: true })

    expect(fetch).toHaveBeenCalledWith(`${API_URL}/login`, expect.objectContaining({ method: 'POST' }))
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ login: 'lecteur', password: 'secret' })
    expect(chrome.storage.local.donnees).toEqual({ jeton: 'jeton-1', jetonRenouvellement: 'renouvellement-1' })
  })

  it('affiche le message de l’API pour un compte désactivé', async () => {
    fetch.mockResolvedValueOnce(reponse(401, { type: 'compte-desactive', code: 401, message: 'Votre compte a été désactivé.' }))

    expect(await connecter('desactive', 'secret')).toEqual({ ok: false, message: 'Votre compte a été désactivé.' })
    expect(chrome.storage.local.donnees).toEqual({})
  })

  it('affiche le message de l’API pour un mot de passe fuité', async () => {
    const message = 'Votre mot de passe figure dans une fuite de données connue. Connectez-vous sur le site pour en choisir un nouveau.'
    fetch.mockResolvedValueOnce(reponse(403, { type: 'mot-de-passe-fuite', code: 403, message }))

    expect(await connecter('lecteur', 'secret')).toEqual({ ok: false, message })
    expect(chrome.storage.local.donnees).toEqual({})
  })

  it('affiche « Identifiants invalides. » pour un refus sans identifiant, quel que soit son message', async () => {
    fetch.mockResolvedValueOnce(reponse(401, { code: 401, message: 'Bad credentials' }))

    expect(await connecter('lecteur', 'faux')).toEqual({ ok: false, message: 'Identifiants invalides.' })
  })

  it('affiche « Identifiants invalides. » pour un refus dont l’identifiant n’est pas reconnu', async () => {
    fetch.mockResolvedValueOnce(reponse(401, { type: 'autre-refus', code: 401, message: 'Other refusal' }))

    expect(await connecter('lecteur', 'secret')).toEqual({ ok: false, message: 'Identifiants invalides.' })
  })

  it('remplace le message anglais des identifiants faux par « Identifiants invalides. »', async () => {
    fetch.mockResolvedValueOnce(reponse(401, { code: 401, message: 'Invalid credentials.' }))

    expect(await connecter('lecteur', 'faux')).toEqual({ ok: false, message: 'Identifiants invalides.' })
  })

  it('remplace le message anglais du blocage des tentatives par « Trop de tentatives de connexion. Réessayez dans une minute. » pour une attente d’une minute ou moins', async () => {
    fetch.mockResolvedValueOnce(reponse(429, { code: 429, message: 'Too many failed login attempts, please try again in 1 minute.' }, { 'Retry-After': '60' }))
    expect(await connecter('lecteur', 'secret')).toEqual({ ok: false, message: 'Trop de tentatives de connexion. Réessayez dans une minute.' })

    fetch.mockResolvedValueOnce(reponse(429, { code: 429 }, { 'Retry-After': '1' }))
    expect(await connecter('lecteur', 'secret')).toEqual({ ok: false, message: 'Trop de tentatives de connexion. Réessayez dans une minute.' })
    expect(await chrome.storage.local.get('jeton')).toEqual({})
  })

  it('donne l’attente en minutes entières, arrondies au-dessus, pour un blocage plus long', async () => {
    fetch.mockResolvedValueOnce(reponse(429, { code: 429 }, { 'Retry-After': '61' }))
    expect(await connecter('lecteur', 'secret')).toEqual({ ok: false, message: 'Trop de tentatives de connexion. Réessayez dans 2 minutes.' })

    fetch.mockResolvedValueOnce(reponse(429, { code: 429 }, { 'Retry-After': '3720' }))
    expect(await connecter('lecteur', 'secret')).toEqual({ ok: false, message: 'Trop de tentatives de connexion. Réessayez dans 62 minutes.' })
  })

  it('dit « Réessayez plus tard » sans attente lisible', async () => {
    fetch.mockResolvedValueOnce(reponse(429, { code: 429 }))
    expect(await connecter('lecteur', 'secret')).toEqual({ ok: false, message: 'Trop de tentatives de connexion. Réessayez plus tard.' })

    fetch.mockResolvedValueOnce(reponse(429, { code: 429 }, { 'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT' }))
    expect(await connecter('lecteur', 'secret')).toEqual({ ok: false, message: 'Trop de tentatives de connexion. Réessayez plus tard.' })
  })

  it('affiche « Identifiants invalides. » quand l’API ne donne pas de message', async () => {
    fetch.mockResolvedValueOnce(reponse(401))

    expect(await connecter('lecteur', 'faux')).toEqual({ ok: false, message: 'Identifiants invalides.' })
  })

  it('affiche « Erreur de connexion au serveur. » si l’API ne répond pas', async () => {
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))

    expect(await connecter('lecteur', 'secret')).toEqual({ ok: false, message: 'Erreur de connexion au serveur.' })
  })

  it('affiche « Erreur de connexion au serveur. » si l’API est en erreur', async () => {
    fetch.mockResolvedValueOnce(reponse(502))

    expect(await connecter('lecteur', 'secret')).toEqual({ ok: false, message: 'Erreur de connexion au serveur.' })
  })
})

describe('utilisateur connecté (règle « extension - fenêtre » 3 et 4)', () => {
  it('sans session, ne fait aucun appel à l’API', async () => {
    expect(await utilisateur()).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('donne le login et le nombre de webtoons par un seul appel à GET /me', async () => {
    connecte()
    fetch.mockResolvedValueOnce(reponse(200, { username: 'lecteur', total: 12 }))

    expect(await utilisateur()).toEqual({ login: 'lecteur', total: 12 })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(`${API_URL}/me`, {
      headers: { Authorization: 'Bearer jeton-1', Accept: 'application/json' },
      signal: expect.any(AbortSignal),
    })
  })

  it('lève une erreur sans déconnecter si l’API ne répond pas (règle « extension - fenêtre » 4)', async () => {
    connecte()
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))

    await expect(utilisateur()).rejects.toThrow()
    expect(chrome.storage.local.donnees).toEqual({ jeton: 'jeton-1', jetonRenouvellement: 'renouvellement-1' })
  })

  it('chaque appel à l’API a un délai maximal (règle « extension - fenêtre » 4)', async () => {
    connecte()
    fetch
      .mockResolvedValueOnce(reponse(401))
      .mockResolvedValueOnce(reponse(200, { token: 'jeton-2', refresh_token: 'renouvellement-2' }))
      .mockResolvedValueOnce(reponse(200, { username: 'lecteur', total: 1 }))
      .mockResolvedValueOnce(reponse(200, { token: 'jeton-3', refresh_token: 'renouvellement-3' }))

    await utilisateur()
    await connecter('lecteur', 'secret')

    expect(fetch).toHaveBeenCalledTimes(4)
    for (const [, options] of fetch.mock.calls) expect(options.signal).toBeInstanceOf(AbortSignal)
  })

  it('le délai maximal est de DELAI_API_MS, et son dépassement sur GET /me lève une erreur sans déconnecter', async () => {
    const delai = vi.spyOn(AbortSignal, 'timeout')
    connecte()
    fetch.mockRejectedValueOnce(new DOMException('délai dépassé', 'TimeoutError'))

    await expect(utilisateur()).rejects.toThrow()

    expect(delai).toHaveBeenCalledWith(DELAI_API_MS)
    expect(chrome.storage.local.donnees).toEqual({ jeton: 'jeton-1', jetonRenouvellement: 'renouvellement-1' })
  })

  it('une connexion sans réponse dans le délai : « Erreur de connexion au serveur. »', async () => {
    fetch.mockRejectedValueOnce(new DOMException('délai dépassé', 'TimeoutError'))

    expect(await connecter('lecteur', 'secret')).toEqual({ ok: false, message: 'Erreur de connexion au serveur.' })
  })

  it('un renouvellement sans réponse dans le délai ne déconnecte pas', async () => {
    connecte()
    fetch.mockResolvedValueOnce(reponse(401)).mockRejectedValueOnce(new DOMException('délai dépassé', 'TimeoutError'))

    await expect(utilisateur()).rejects.toThrow()
    expect(chrome.storage.local.donnees).toEqual({ jeton: 'jeton-1', jetonRenouvellement: 'renouvellement-1' })
  })

  it('lève une erreur si l’API répond autre chose qu’un succès ou un 401', async () => {
    connecte()
    fetch.mockResolvedValueOnce(reponse(500))

    await expect(utilisateur()).rejects.toThrow()
    expect(chrome.storage.local.donnees.jeton).toBe('jeton-1')
  })
})

describe('session (règles « extension - connexion » 4 et 5)', () => {
  it('renouvelle un jeton expiré, garde les nouveaux jetons et rejoue la requête', async () => {
    connecte()
    fetch
      .mockResolvedValueOnce(reponse(401, { message: 'Expired JWT Token' }))
      .mockResolvedValueOnce(reponse(200, { token: 'jeton-2', refresh_token: 'renouvellement-2' }))
      .mockResolvedValueOnce(reponse(200, { username: 'lecteur', total: 3 }))

    expect(await utilisateur()).toEqual({ login: 'lecteur', total: 3 })

    expect(fetch.mock.calls[1][0]).toBe(`${API_URL}/token/refresh`)
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ refresh_token: 'renouvellement-1' })
    expect(fetch.mock.calls[2][1].headers.Authorization).toBe('Bearer jeton-2')
    expect(chrome.storage.local.donnees).toEqual({ jeton: 'jeton-2', jetonRenouvellement: 'renouvellement-2' })
  })

  it('déconnecte si le renouvellement est refusé (session expirée, compte désactivé)', async () => {
    connecte()
    fetch.mockResolvedValueOnce(reponse(401)).mockResolvedValueOnce(reponse(401, { message: 'JWT Refresh Token Not Found' }))

    expect(await utilisateur()).toBeNull()
    expect(chrome.storage.local.donnees).toEqual({})
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('déconnecte si le renouvellement ne renvoie pas de nouveau jeton de renouvellement', async () => {
    connecte()
    fetch.mockResolvedValueOnce(reponse(401)).mockResolvedValueOnce(reponse(200, { token: 'jeton-2' }))

    expect(await utilisateur()).toBeNull()
    expect(chrome.storage.local.donnees).toEqual({})
  })

  it('déconnecte si la requête rejouée est encore refusée, et invalide la nouvelle clé', async () => {
    connecte()
    fetch
      .mockResolvedValueOnce(reponse(401))
      .mockResolvedValueOnce(reponse(200, { token: 'jeton-2', refresh_token: 'renouvellement-2' }))
      .mockResolvedValueOnce(reponse(401))
      .mockResolvedValueOnce(reponse(200))

    expect(await requete('/me')).toBeNull()
    expect(chrome.storage.local.donnees).toEqual({})
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(fetch.mock.calls[3][0]).toBe(`${API_URL}/token/invalidate`)
    expect(JSON.parse(fetch.mock.calls[3][1].body)).toEqual({ refresh_token: 'renouvellement-2' })
  })

  it('ne lance qu’un renouvellement pour deux requêtes expirées en même temps', async () => {
    connecte()
    fetch.mockImplementation(async (url, options) => {
      if (url.endsWith('/token/refresh')) return reponse(200, { token: 'jeton-2', refresh_token: 'renouvellement-2' })
      return options.headers.Authorization === 'Bearer jeton-2' ? reponse(200, { username: 'lecteur', total: 1 }) : reponse(401)
    })

    const [premier, second] = await Promise.all([requete('/me'), requete('/me')])

    expect(premier.status).toBe(200)
    expect(second.status).toBe(200)
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('/token/refresh'))).toHaveLength(1)
  })

  it('ne déconnecte pas si le renouvellement échoue faute de réseau', async () => {
    connecte()
    fetch.mockResolvedValueOnce(reponse(401)).mockRejectedValueOnce(new TypeError('Failed to fetch'))

    await expect(requete('/me')).rejects.toThrow()
    expect(chrome.storage.local.donnees).toEqual({ jeton: 'jeton-1', jetonRenouvellement: 'renouvellement-1' })
  })

  it('ne déconnecte pas si l’API est en erreur pendant le renouvellement (502)', async () => {
    connecte()
    fetch.mockResolvedValueOnce(reponse(401)).mockResolvedValueOnce(reponse(502))

    await expect(utilisateur()).rejects.toThrow('POST /token/refresh : 502')
    expect(chrome.storage.local.donnees).toEqual({ jeton: 'jeton-1', jetonRenouvellement: 'renouvellement-1' })
  })

  it('garde la session dans storage.local, qui survit à la fermeture du navigateur', async () => {
    fetch.mockResolvedValueOnce(reponse(200, { token: 'jeton-1', refresh_token: 'renouvellement-1' }))

    await connecter('lecteur', 'secret')

    expect(chrome.storage.local.set).toHaveBeenCalled()
    expect(chrome.storage.session.set).not.toHaveBeenCalled()
  })
})

describe('déconnexion (règles « extension - connexion » 6 et 7)', () => {
  const appels = () => fetch.mock.calls.map(([url, options]) => [url.replace(API_URL, ''), options.body && JSON.parse(options.body).refresh_token])
  const jetons = (numero) => reponse(200, { token: `jeton-${numero}`, refresh_token: `renouvellement-${numero}` })

  /** Réponse de l'API donnée plus tard par le test. */
  function enAttente() {
    let repondre, echouer
    const promesse = new Promise((resolve, reject) => { [repondre, echouer] = [resolve, reject] })
    return { promesse, repondre, echouer }
  }

  /** Laisse finir la fermeture sur l'API, que la déconnexion n'attend pas. */
  const laisserFinir = () => new Promise((resolve) => setTimeout(resolve, 5))

  it('efface la session, puis renouvelle la clé et invalide la nouvelle sur l’API, sans jeton d’accès', async () => {
    connecte()
    fetch.mockResolvedValueOnce(jetons(2)).mockResolvedValueOnce(reponse(200))

    await deconnecter()
    expect(chrome.storage.local.donnees).toEqual({})
    await laisserFinir()

    expect(appels()).toEqual([['/token/refresh', 'renouvellement-1'], ['/token/invalidate', 'renouvellement-2']])
    for (const [, options] of fetch.mock.calls) {
      expect(options.headers.Authorization).toBeUndefined()
      expect(options.signal).toBeInstanceOf(AbortSignal)
    }
    expect(chrome.storage.local.donnees).toEqual({})
  })

  it('n’attend pas l’API', async () => {
    connecte()
    fetch.mockReturnValue(new Promise(() => {}))

    await deconnecter()

    expect(chrome.storage.local.donnees).toEqual({})
  })

  it('sans session, n’appelle pas l’API', async () => {
    await deconnecter()
    await laisserFinir()

    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['API injoignable', () => fetch.mockRejectedValue(new TypeError('Failed to fetch')), 1],
    ['API en erreur', () => fetch.mockResolvedValue(reponse(502)), 1],
    ['renouvellement refusé (clé déjà utilisée par une copie)', () => fetch.mockResolvedValue(reponse(401)), 1],
    ['invalidation en échec', () => fetch.mockResolvedValueOnce(jetons(2)).mockRejectedValueOnce(new TypeError('Failed to fetch')), 2],
  ])('déconnecte le navigateur sans erreur : %s', async (_cas, preparer, nombre) => {
    connecte()
    preparer()

    await deconnecter()
    await laisserFinir()

    expect(fetch).toHaveBeenCalledTimes(nombre)
    expect(chrome.storage.local.donnees).toEqual({})
  })

  it('une reconnexion immédiate n’est pas touchée par la fermeture de l’ancienne session', async () => {
    connecte()
    const renouvellement = enAttente()
    fetch
      .mockReturnValueOnce(renouvellement.promesse)
      .mockResolvedValueOnce(reponse(200, { token: 'autre-jeton', refresh_token: 'autre-renouvellement' }))
      .mockResolvedValueOnce(reponse(200))

    await deconnecter()
    await connecter('autre', 'secret')
    renouvellement.repondre(jetons(2))
    await laisserFinir()

    expect(appels().at(-1)).toEqual(['/token/invalidate', 'renouvellement-2'])
    expect(chrome.storage.local.donnees).toEqual({ jeton: 'autre-jeton', jetonRenouvellement: 'autre-renouvellement' })
  })

  it('pendant un renouvellement : attend sa clé et l’invalide, sans second renouvellement ni reconnexion', async () => {
    connecte()
    const renouvellement = enAttente()
    fetch.mockResolvedValueOnce(reponse(401)).mockReturnValueOnce(renouvellement.promesse).mockResolvedValueOnce(reponse(200))
    const lecture = utilisateur()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    await deconnecter()
    renouvellement.repondre(jetons(2))

    expect(await lecture).toBeNull()
    await laisserFinir()
    expect(appels()).toEqual([['/me', undefined], ['/token/refresh', 'renouvellement-1'], ['/token/invalidate', 'renouvellement-2']])
    expect(chrome.storage.local.donnees).toEqual({})
  })

  it('pendant un renouvellement qui échoue sans refus : reprend avec l’ancienne clé', async () => {
    connecte()
    const renouvellement = enAttente()
    fetch
      .mockResolvedValueOnce(reponse(401))
      .mockReturnValueOnce(renouvellement.promesse)
      .mockResolvedValueOnce(jetons(2))
      .mockResolvedValueOnce(reponse(200))
    const lecture = utilisateur()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    await deconnecter()
    renouvellement.echouer(new DOMException('délai dépassé', 'TimeoutError'))

    expect(await lecture).toBeNull()
    await laisserFinir()
    expect(appels().slice(2)).toEqual([['/token/refresh', 'renouvellement-1'], ['/token/invalidate', 'renouvellement-2']])
  })

  it('pendant un renouvellement refusé : aucun appel de plus, et une nouvelle session n’est pas effacée', async () => {
    connecte()
    const renouvellement = enAttente()
    fetch
      .mockResolvedValueOnce(reponse(401))
      .mockReturnValueOnce(renouvellement.promesse)
      .mockResolvedValueOnce(reponse(200, { token: 'autre-jeton', refresh_token: 'autre-renouvellement' }))
    const lecture = utilisateur()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    await deconnecter()
    await connecter('autre', 'secret')
    renouvellement.repondre(reponse(401))

    expect(await lecture).toBeNull()
    await laisserFinir()
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(chrome.storage.local.donnees).toEqual({ jeton: 'autre-jeton', jetonRenouvellement: 'autre-renouvellement' })
  })

  it('la nouvelle session ne reçoit pas les jetons d’un renouvellement de l’ancienne', async () => {
    connecte()
    const ancien = enAttente()
    fetch
      .mockResolvedValueOnce(reponse(401))
      .mockReturnValueOnce(ancien.promesse)
      .mockResolvedValueOnce(reponse(200, { token: 'autre-jeton', refresh_token: 'autre-renouvellement' }))
      .mockResolvedValueOnce(reponse(401))
      .mockResolvedValueOnce(reponse(200, { token: 'autre-jeton-2', refresh_token: 'autre-renouvellement-2' }))
      .mockResolvedValueOnce(reponse(200, { username: 'autre', total: 1 }))
    const lecture = utilisateur()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    await deconnecter()
    await connecter('autre', 'secret')

    expect(await utilisateur()).toEqual({ login: 'autre', total: 1 })

    fetch.mockResolvedValue(reponse(200))
    ancien.repondre(jetons(2))
    expect(await lecture).toBeNull()
    await laisserFinir()
    expect(chrome.storage.local.donnees).toEqual({ jeton: 'autre-jeton-2', jetonRenouvellement: 'autre-renouvellement-2' })
  })

  it.each([
    ['réussit', (requeteEnCours) => requeteEnCours.repondre(reponse(200, { username: 'lecteur', total: 1 }))],
    ['est refusée', (requeteEnCours) => requeteEnCours.repondre(reponse(401))],
    ['échoue', (requeteEnCours) => requeteEnCours.echouer(new TypeError('Failed to fetch'))],
  ])('une requête en cours au clic, qui %s ensuite, rend « non connecté » sans être rejouée', async (_cas, finir) => {
    connecte()
    const requeteEnCours = enAttente()
    fetch.mockReturnValueOnce(requeteEnCours.promesse).mockResolvedValueOnce(jetons(2)).mockResolvedValueOnce(reponse(200))
    const lecture = utilisateur()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))

    await deconnecter()
    finir(requeteEnCours)

    expect(await lecture).toBeNull()
    await laisserFinir()
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('une requête en cours au clic, refusée après une reconnexion, ne touche pas la nouvelle session', async () => {
    connecte()
    const requeteEnCours = enAttente()
    fetch
      .mockReturnValueOnce(requeteEnCours.promesse)
      .mockResolvedValueOnce(jetons(2))
      .mockResolvedValueOnce(reponse(200))
      .mockResolvedValueOnce(reponse(200, { token: 'autre-jeton', refresh_token: 'autre-renouvellement' }))
    const lecture = utilisateur()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    await deconnecter()
    await laisserFinir()
    await connecter('autre', 'secret')

    requeteEnCours.repondre(reponse(401))

    expect(await lecture).toBeNull()
    await laisserFinir()
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(chrome.storage.local.donnees).toEqual({ jeton: 'autre-jeton', jetonRenouvellement: 'autre-renouvellement' })
  })

  it.each([
    ['réussit', reponse(200, { username: 'lecteur', total: 1 })],
    ['est refusée', reponse(401)],
  ])('une requête rejouée en cours au clic, qui %s après une reconnexion, ne touche pas la nouvelle session', async (_cas, fin) => {
    connecte()
    const rejouee = enAttente()
    fetch
      .mockResolvedValueOnce(reponse(401))
      .mockResolvedValueOnce(jetons(2))
      .mockReturnValueOnce(rejouee.promesse)
      .mockResolvedValueOnce(jetons(3))
      .mockResolvedValueOnce(reponse(200))
      .mockResolvedValueOnce(reponse(200, { token: 'autre-jeton', refresh_token: 'autre-renouvellement' }))
    const lecture = utilisateur()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
    await deconnecter()
    await laisserFinir()
    await connecter('autre', 'secret')

    rejouee.repondre(fin)

    expect(await lecture).toBeNull()
    await laisserFinir()
    expect(appels().slice(3, 5)).toEqual([['/token/refresh', 'renouvellement-2'], ['/token/invalidate', 'renouvellement-3']])
    expect(fetch).toHaveBeenCalledTimes(6)
    expect(chrome.storage.local.donnees).toEqual({ jeton: 'autre-jeton', jetonRenouvellement: 'autre-renouvellement' })
  })
})
