# Ronéo

Bibliothèque personnelle pour réunir, trier et lire des textes venus d'archives en ligne et de PDF.

- **Sources** : libcom.org, marxists.org (toutes langues), theanarchistlibrary.org et ses sites frères, Infokiosques, Archives autonomes, Wikisource, La Bataille socialiste, Troploin, CrimethInc., lundimatin et quelques autres depuis « Ajouter », toute autre page web, PDF en ligne ou sur l'ordinateur.
- **Tri** : liste, auteur, tag, source, format, durée de lecture, recherche dans le texte intégral.
- **Listes et tags** : dans un texte, cochez « À lire », « Lu » ou créez une liste ; ajoutez ou retirez des tags. « À lire » et « Lu » s'excluent. « Gérer les listes » les renomme ou les supprime ; « Sélectionner » classe plusieurs textes d'un coup.
- **Marque-page** : un par texte, enregistré avec la bibliothèque. Pour les pages d'origine d'un PDF, on note le numéro de page.
- **Lecture** : police, taille, interligne, largeur, alignement, paragraphes, couleur du papier. Le texte des PDF est extrait pour suivre ces réglages ; les pages d'origine restent consultables.

## Lancer

Node.js 24.15 ou plus récent.

```sh
npm install
npm start      # http://localhost:4848
npm test
```

`PORT` change le port. `RONEO_DATA` change le dossier des données (par défaut `data/`, hors de git). `HOST` change l'adresse d'écoute.

L'application n'a pas de compte ni de mot de passe : elle n'écoute que sur `127.0.0.1` et ne doit pas être exposée telle quelle sur Internet.

## Lancer avec Docker

```sh
mkdir -p data                # avant le premier lancement, sinon Docker le crée au nom de root
docker compose up -d --build # http://localhost:4848
docker compose down
```

Le conteneur utilise le même dossier `data/` : une bibliothèque existante est reprise telle quelle. Arrêtez d'abord `npm start`, qui occupe le même port. Le port n'est publié que sur `127.0.0.1`. Le conteneur tourne avec l'utilisateur 1000, qui doit pouvoir écrire dans `data/`.

## Sauvegarder

```sh
npm run backup -- ~/Sauvegardes
```

Crée un dossier daté contenant la base et les PDF, même pendant que l'application tourne. Pour restaurer : arrêter l'application, puis remplacer le contenu de `data/` par celui de ce dossier. Sans Node.js, avec Docker :

```sh
mkdir -p ~/Sauvegardes
docker compose run --rm -v ~/Sauvegardes:/sauvegardes roneo node backup.js /sauvegardes
```

## Ajouter

« Ajouter » ouvre une archive ou une adresse. Sur une page d'index, cochez les textes voulus : « Ajouter » crée une fiche par texte, « Réunir en un seul livre » assemble les chapitres dans l'ordre de la page. « Chercher dans toutes les archives » compare un nom ou un thème aux index publiés par les archives, sans tenir compte des majuscules, des accents ni des variantes courantes (Bakounine, Bakunin). « Rassembler » ouvre les listes trouvées et réunit leurs textes. Les index sont lus à la première recherche puis gardés une semaine ; `catalog.js` contient la liste des sources.

Les archives sont interrogées au plus une fois par seconde.

## Importer le torrent d'Anarchist Library

L'archive (environ 13 Go compressés, toutes langues, mise à jour chaque trimestre) se télécharge avec un client BitTorrent : <https://theanarchistlibrary.org/torrent/tal.torrent>. Seuls deux types de fichiers sont utiles :

```sh
mkdir tal
tar -xzf tal-*.tar.gz -C tal --wildcards '*.muse' '*.bare.html'
npm run import-torrent -- tal --lang=fr      # ou --lang=fr,en
```

L'import peut être interrompu puis relancé : les textes déjà présents sont ignorés.
