"use strict";

/**
 * Lista curada das maiores cidades do Brasil, cobrindo os 27 estados.
 * Usada no modo "Brasil inteiro" para varrer o país pelo Google Maps
 * (uma busca por cidade). Concentra a maior densidade de empresas do país
 * sem precisar percorrer os ~5.570 municípios.
 *
 * Formato "Cidade, UF" — entra direto na busca do Maps
 * (ex.: "concessionária em São Paulo, SP") e evita ambiguidade de nomes.
 */

const BRAZIL_CITIES = [
  // --- Norte ---
  "Manaus, AM", "Belém, PA", "Ananindeua, PA", "Santarém, PA",
  "Porto Velho, RO", "Ji-Paraná, RO", "Rio Branco, AC",
  "Boa Vista, RR", "Macapá, AP", "Palmas, TO", "Araguaína, TO",

  // --- Nordeste ---
  "Salvador, BA", "Feira de Santana, BA", "Vitória da Conquista, BA", "Camaçari, BA",
  "Recife, PE", "Jaboatão dos Guararapes, PE", "Caruaru, PE", "Petrolina, PE",
  "Fortaleza, CE", "Caucaia, CE", "Juazeiro do Norte, CE", "Sobral, CE",
  "São Luís, MA", "Imperatriz, MA",
  "Teresina, PI", "Parnaíba, PI",
  "Natal, RN", "Mossoró, RN",
  "João Pessoa, PB", "Campina Grande, PB",
  "Maceió, AL", "Arapiraca, AL",
  "Aracaju, SE", "Nossa Senhora do Socorro, SE",

  // --- Centro-Oeste ---
  "Brasília, DF",
  "Goiânia, GO", "Aparecida de Goiânia, GO", "Anápolis, GO", "Rio Verde, GO",
  "Campo Grande, MS", "Dourados, MS", "Três Lagoas, MS",
  "Cuiabá, MT", "Várzea Grande, MT", "Rondonópolis, MT", "Sinop, MT",

  // --- Sudeste ---
  "São Paulo, SP", "Guarulhos, SP", "Campinas, SP", "São Bernardo do Campo, SP",
  "Santo André, SP", "Osasco, SP", "Ribeirão Preto, SP", "Sorocaba, SP",
  "São José dos Campos, SP", "Santos, SP", "Bauru, SP", "Piracicaba, SP",
  "Jundiaí, SP", "São José do Rio Preto, SP", "Presidente Prudente, SP",
  "Rio de Janeiro, RJ", "São Gonçalo, RJ", "Duque de Caxias, RJ", "Nova Iguaçu, RJ",
  "Niterói, RJ", "Campos dos Goytacazes, RJ", "Petrópolis, RJ", "Volta Redonda, RJ",
  "Belo Horizonte, MG", "Uberlândia, MG", "Contagem, MG", "Juiz de Fora, MG",
  "Betim, MG", "Montes Claros, MG", "Uberaba, MG", "Governador Valadares, MG",
  "Vitória, ES", "Vila Velha, ES", "Serra, ES", "Cariacica, ES", "Cachoeiro de Itapemirim, ES",

  // --- Sul ---
  "Curitiba, PR", "Londrina, PR", "Maringá, PR", "Ponta Grossa, PR",
  "Cascavel, PR", "Foz do Iguaçu, PR", "São José dos Pinhais, PR",
  "Porto Alegre, RS", "Caxias do Sul, RS", "Pelotas, RS", "Canoas, RS",
  "Santa Maria, RS", "Novo Hamburgo, RS", "Passo Fundo, RS",
  "Florianópolis, SC", "Joinville, SC", "Blumenau, SC", "Chapecó, SC",
  "Criciúma, SC", "Itajaí, SC", "São José, SC",
];

module.exports = { BRAZIL_CITIES };
