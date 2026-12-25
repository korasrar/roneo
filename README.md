<div align="center">

<img src="public/icon.svg" width="72" alt="">

# Ronéo

**Votre bibliothèque personnelle de textes politiques et de brochures.**<br>
Réunir des archives en ligne et des PDF, les classer, les lire, les annoter, les emporter.

[![Tests](https://github.com/korasrar/roneo/actions/workflows/test.yml/badge.svg)](https://github.com/korasrar/roneo/actions/workflows/test.yml)
![Node.js 24.15 ou plus récent](https://img.shields.io/badge/Node.js-%E2%89%A5%2024.15-43299b)
![Docker](https://img.shields.io/badge/Docker-pr%C3%AAt-43299b)

<img src="docs/bibliotheque.png" width="860" alt="La bibliothèque : filtres à gauche, textes présentés comme des couvertures de brochures">

</div>

## Sommaire

- [Fonctions](#fonctions)
- [Démarrage rapide](#démarrage-rapide)
- [Utilisation](#utilisation)
- [Données et sauvegarde](#données-et-sauvegarde)
- [Configuration](#configuration)
- [Sécurité](#sécurité)
- [Développement](#développement)

## Fonctions

| | |
|---|---|
| **Réunir** | Import depuis une quinzaine d'archives, toute autre page web, un PDF en ligne ou sur l'ordinateur. Recherche d'un auteur ou d'un thème dans plusieurs archives à la fois. |
| **Classer** | Listes, tags, filtres par auteur, source et format, tri par durée de lecture, classement de plusieurs textes d'un coup. |
| **Retrouver** | Recherche dans le texte intégral, avec l'extrait correspondant et un accès direct au passage. |
| **Lire** | Police, taille, interligne, largeur, alignement et couleur du papier au choix. Marque-page. Le texte des PDF suit les mêmes réglages. |
| **Annoter** | Surlignage, notes et citations avec leur référence. Toutes les notes sont réunies sur une page. |
| **Emporter** | Export EPUB d'un texte ou d'une liste entière, pour liseuse ou téléphone. |

<p align="center">
  <img src="docs/recherche.png" width="49%" alt="Résultats de recherche avec les mots trouvés mis en évidence dans leur phrase">
  <img src="docs/lecture.png" width="49%" alt="Un texte ouvert, avec un passage surligné">
</p>

## Démarrage rapide

### Avec Docker

```sh
git clone https://github.com/korasrar/roneo.git
cd roneo
mkdir -p data                  # avant le premier lancement, sinon Docker le crée au nom de root
docker compose up -d --build
```

Ouvrez <http://localhost:4848>. `docker compose down` arrête l'application sans toucher aux textes.

Le conteneur tourne avec l'utilisateur 1000, qui doit pouvoir écrire dans `data/`.

### Avec Node.js

Node.js 24.15 ou plus récent.

```sh
npm install
npm start
```

Les deux méthodes utilisent le même dossier `data/` : on peut passer de l'une à l'autre, mais pas les lancer en même temps, car elles occupent le même port.

### Mettre à jour

```sh
git pull
docker compose up -d --build   # ou : npm install && npm start
```

La base est adaptée au démarrage. Faites une [sauvegarde](#données-et-sauvegarde) avant.

## Utilisation

### Ajouter des textes

« Ajouter » ouvre une archive, une adresse ou un PDF. Sur une page d'index, cochez les textes voulus :

- **Ajouter** crée une fiche par texte ;
- **Réunir en un seul livre** assemble les chapitres dans l'ordre de la page.

**Chercher dans toutes les archives** compare un nom ou un thème aux index publiés par les archives, sans tenir compte des majuscules, des accents ni des variantes courantes (Bakounine, Bakunin). « Rassembler » ouvre les listes trouvées et réunit leurs textes. Les index sont lus à la première recherche, puis gardés une semaine.

<details>
<summary>Archives proposées</summary>

libcom.org, marxists.org (toutes langues), The Anarchist Library et ses sites frères, Infokiosques, Archives autonomes, Wikisource, La Bataille socialiste, Troploin, CrimethInc., lundimatin, Tendance communiste internationaliste, Viewpoint Magazine, Endnotes, Libertarian Labyrinth.

Ces sites sont souvent tenus par des bénévoles : chacun est interrogé au plus une fois par seconde.

</details>

### Classer

Dans un texte, cochez « À lire » ou « Lu » (l'un exclut l'autre), créez une liste, ajoutez ou retirez des tags. « Sélectionner » classe plusieurs textes d'un coup. « Gérer les listes » les renomme, les réunit, les supprime ou les exporte.

### Chercher un passage

La recherche porte sur les titres, les auteurs et les textes, et trouve aussi les débuts de mots. Ouvrez un résultat pour arriver sur l'extrait affiché ; « Précédent » et « Suivant » parcourent les autres passages.

### Annoter et citer

Sélectionnez un passage dans un texte :

- **Surligner** le marque ;
- **Annoter** y ajoute une note ;
- **Citer** le copie avec l'auteur, le titre, la source et l'adresse.

Cliquez sur un passage surligné pour ouvrir sa note. La page « Notes » les réunit toutes et permet d'y chercher. Supprimer un texte supprime ses notes.

Les pages d'origine d'un PDF ne s'annotent pas : seul leur texte extrait le permet.

### Exporter en EPUB

« Exporter en EPUB » dans un texte, ou « EPUB » à côté d'une liste dans « Gérer les listes ». Les images sont remplacées par un lien. Les PDF scannés n'ont pas de texte à exporter : dans une liste, seule leur fiche figure.

### Importer le torrent d'Anarchist Library

L'archive (environ 13 Go compressés, toutes langues, mise à jour chaque trimestre) se télécharge avec un client BitTorrent : <https://theanarchistlibrary.org/torrent/tal.torrent>. Seuls deux types de fichiers sont utiles :

```sh
mkdir tal
tar -xzf tal-*.tar.gz -C tal --wildcards '*.muse' '*.bare.html'
npm run import-torrent -- tal --lang=fr      # ou --lang=fr,en
```

L'import peut être interrompu puis relancé : les textes déjà présents sont ignorés.

## Données et sauvegarde

Tout est dans `data/`, hors de git : la base `roneo.db` (textes, listes, notes) et les PDF d'origine dans `pdf/`. Seuls les réglages de lecture et la dernière position dans chaque texte restent dans le navigateur.

```sh
npm run backup -- ~/Sauvegardes
```

Cette commande crée un dossier daté, même pendant que l'application tourne. Sans Node.js, avec Docker :

```sh
mkdir -p ~/Sauvegardes
docker compose run --rm -v ~/Sauvegardes:/sauvegardes roneo node backup.js /sauvegardes
```

Pour restaurer, arrêtez l'application, puis remplacez le contenu de `data/` par celui du dossier daté.

## Configuration

| Variable | Rôle | Par défaut |
|---|---|---|
| `PORT` | Port d'écoute | `4848` |
| `HOST` | Adresse d'écoute | `127.0.0.1` (`0.0.0.0` dans l'image Docker) |
| `RONEO_DATA` | Dossier des données | `data/` (`/data` dans l'image Docker) |

## Sécurité

> [!WARNING]
> Ronéo n'a ni compte ni mot de passe. Ne l'exposez pas sur Internet ni sur un réseau partagé.

L'application n'est accessible que depuis l'ordinateur : elle écoute sur `127.0.0.1`, et `compose.yaml` ne publie le port que sur cette adresse. Les requêtes venues d'autres sites sont refusées et le HTML importé est nettoyé avant d'être enregistré.

## Développement

```sh
npm test
```

Serveur HTTP, base SQLite et tests utilisent les modules intégrés à Node.js ; l'interface est en JavaScript sans étape de compilation.

| Fichier | Rôle |
|---|---|
| `server.js` | Serveur HTTP, API, import des pages et des PDF |
| `store.js` | Base de données et listes |
| `extract.js` | Extraction du texte des pages web et des PDF |
| `catalog.js` | Index des archives et recherche d'auteurs ou de thèmes |
| `epub.js` | Export EPUB |
| `backup.js`, `import-torrent.js` | Commandes de sauvegarde et d'import |
| `public/` | Interface |
| `test/` | Tests |

À chaque envoi sur `main`, GitHub Actions lance les tests sous Node.js 24.15 et 26, puis construit et démarre l'image Docker.
