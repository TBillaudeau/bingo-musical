import type {CuratedPreset} from '../types/bingo.ts';

export interface PresetConfig extends CuratedPreset {
  mode: 'chart' | 'playlist_search' | 'track_search';
  query: string;
}

export const CURATED_PRESETS: PresetConfig[] = [
  {
    id: 'top-france',
    title: 'Top Hits du Moment',
    subtitle: 'Les titres les plus écoutés en ce moment',
    category: 'Tendances',
    accent: '#10B981',
    mode: 'chart',
    query: 'top france',
  },
  {
    id: 'annees-2000',
    title: 'Hits Années 2000',
    subtitle: 'Les incontournables de 2000 à 2009',
    category: 'Nostalgie',
    accent: '#6366F1',
    mode: 'playlist_search',
    query: 'hits annees 2000',
  },
  {
    id: 'annees-80-90',
    title: 'Classiques 80s & 90s',
    subtitle: 'Tubes cultes, synthpop et refrains de soirée',
    category: 'Culte',
    accent: '#8B5CF6',
    mode: 'playlist_search',
    query: 'tubes annees 80 90',
  },
  {
    id: 'rap-fr',
    title: 'Rap & Hip-Hop FR',
    subtitle: 'Classiques et hits du rap francophone',
    category: 'Urbain',
    accent: '#059669',
    mode: 'playlist_search',
    query: 'rap francais hits',
  },
  {
    id: 'chanson-francaise',
    title: 'Variété & Chanson FR',
    subtitle: 'Les grands classiques français',
    category: 'Français',
    accent: '#0EA5E9',
    mode: 'playlist_search',
    query: 'chanson francaise classiques',
  },
  {
    id: 'rock-legendaire',
    title: 'Rock Légendaire',
    subtitle: 'Riffs mythiques des années 70 à 2010',
    category: 'Rock',
    accent: '#4F46E5',
    mode: 'playlist_search',
    query: 'rock classics hits',
  },
  {
    id: 'pop-internationale',
    title: 'Pop Internationale',
    subtitle: 'Les grands tubes pop mondiaux',
    category: 'Pop',
    accent: '#7C3AED',
    mode: 'playlist_search',
    query: 'pop hits international',
  },
  {
    id: 'electro-club',
    title: 'Electro & Dancefloor',
    subtitle: 'French Touch, house et sons club',
    category: 'Club',
    accent: '#14B8A6',
    mode: 'playlist_search',
    query: 'french touch electro hits',
  },
];

export const PUBLIC_PRESETS: CuratedPreset[] = CURATED_PRESETS.map(
  ({id, title, subtitle, category, accent}) => ({
    id,
    title,
    subtitle,
    category,
    accent,
  })
);
