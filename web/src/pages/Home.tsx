// Главная: действия по роли, активный рейс (только когда он есть), свёрнутые «Сервисы» и рекомендации.
import { Link } from 'react-router-dom';
import { ArrowRight, Bell, Briefcase, ChevronDown, Globe, Inbox, LayoutGrid, MessageSquare, Route as RouteIcon, Building2, Calculator, LifeBuoy, Package, Plus, Search, ShieldAlert, TrendingUp, Truck, CarFront, Megaphone } from 'lucide-react';
import { api, companyTitle, greetName, Listing, money, ROLE_L, t, Trip, useApp, useEvent, useLoad } from '../core';
import { Empty, Loading } from '../ui';
import { ListingCard, RouteTitle } from '../listing';
import { TripSummary } from './TripPage';

/** Цвет значка плитки по смыслу: машины — зелёный, грузы и работа — янтарный, таможня — фиолетовый, остальное — синий. */
const tint = (to: string) => (/truck|relocation/.test(to) ? 'green' : /flags=customs|intl/.test(to) ? 'customs' : /cargo|jobs/.test(to) ? 'amber' : 'blue');

export default function HomePage() {
  const { me } = useApp();
  const trips = useLoad(() => api<Trip[]>('/trips'));
  const teamDriver = me!.user.companyRole === 'driver';
  // водителю из команды рекомендации грузов не нужны: откликаются владелец и сотрудники
  const rec = useLoad(() => (teamDriver ? Promise.resolve([]) : api<{ kind: 'cargo' | 'truck'; items: (Listing & { matchFor?: number })[] }[]>('/recommendations')), [teamDriver]);
  useEvent('trip position', () => { trips.reload(); });
  const broker = me!.company.kind === 'broker';
  // у брокера рейсов нет — вместо «Активного рейса» его заказы на таможенное оформление
  const jobs = useLoad(() => (broker ? api<BrokerJobBrief[]>('/broker-jobs') : Promise.resolve([] as BrokerJobBrief[])), [broker]);
  useEvent('notify', () => { if (broker) jobs.reload(); });
  const active = trips.data?.find((x) => x.status === 'active');
  const role = me!.user.role;
  const c = me!.company;
  const n = me!.counters;
  // главные действия роли: первая кнопка — основная, точка — только когда есть новое
  type Act = { to: string; icon: React.ReactNode; label: string; n?: number };
  const trips_: Act = { to: '/cabinet/trips', icon: <RouteIcon size={20} />, label: t('Мои рейсы'), n: n.trips };
  const responses: Act = { to: '/cabinet/responses', icon: <Inbox size={20} />, label: t('Отклики'), n: n.responses };
  const messages: Act = { to: '/cabinet/messages', icon: <MessageSquare size={20} />, label: t('Сообщения'), n: n.unread };
  const findCargo: Act = { to: '/search/cargo', icon: <Package size={20} />, label: t('Найти груз') };
  const findTruck: Act = { to: '/search/truck', icon: <Truck size={20} />, label: t('Найти транспорт') };
  const postCargo: Act = { to: '/my/cargo/new', icon: <Plus size={20} />, label: t('Разместить груз') };
  const postTruck: Act = { to: '/my/truck/new', icon: <Plus size={20} />, label: t('Разместить транспорт') };
  // сервисы площадки: свёрнутая строка «Сервисы» и плитки под ней берутся отсюда
  const services = [
    { to: '/tools', icon: <Calculator size={20} />, label: t('Инструменты'), sub: t('Расстояние, стоимость рейса, нагрузка на оси') },
    ...(teamDriver ? [] : [
      { to: '/services', icon: <Megaphone size={20} />, label: t('Услуги'), sub: t('Перегонщики, сопровождение негабарита, брокеры') },
      // водителю из команды цены не показываются (сервер закрывает /stats)
      { to: '/prices', icon: <TrendingUp size={20} />, label: t('Цены'), sub: t('Ставки по направлениям и кузовам') },
    ]),
    { to: '/cabinet/catalog', icon: <Building2 size={20} />, label: t('Проверка компаний'), sub: t('Рейтинг, отзывы, чёрный список') },
    // у водителя «Работа» — своя плитка выше и баннер ниже
    ...(role === 'driver' ? [] : [{ to: '/jobs', icon: <Briefcase size={20} />, label: t('Работа'), sub: t('Вакансии, резюме и перегон машин') }]),
    { to: '/help', icon: <LifeBuoy size={20} />, label: t('Помощь'), sub: t('Ответы, безопасность, поддержка') },
  ];
  const acts: Act[] = teamDriver
    ? [{ ...trips_, label: t('Мой рейс'), n: 0 }, { to: '/notifications', icon: <Bell size={20} />, label: t('Уведомления'), n: n.notifications }]
    : role === 'customer' ? [postCargo, findTruck, responses, trips_]
    : role === 'carrier' ? [findCargo, postTruck, trips_, messages]
    : role === 'broker' ? [
        { to: '/search/cargo?flags=customs&intl=1', icon: <Package size={20} />, label: t('Грузы, где нужен брокер') },
        { to: '/search/cargo?intl=1', icon: <Globe size={20} />, label: t('Международные грузы') },
        { to: '/services?cat=mine', icon: <Megaphone size={20} />, label: t('Моя карточка услуг') },
        messages,
      ]
    // водитель на своей машине берёт грузы заказчиков, логистов и экспедиторов
    : role === 'driver' ? [findCargo, trips_, { to: '/jobs', icon: <Briefcase size={20} />, label: t('Работа') }, { to: '/relocation', icon: <CarFront size={20} />, label: t('Перегон') }]
    // логист и экспедитор
    : [postCargo, findTruck, findCargo, responses];

  return (
    <div className="stack">
      {/* приветствие без синей плашки: роль и компания мелко, имя крупно */}
      <section className="greet">
        <div className="muted small">{t(ROLE_L[role])} · {companyTitle(c)}</div>
        <h1>{t('Здравствуйте, {name}!', { name: greetName(me!.user.name) })}</h1>
      </section>
      {/* поиск — самое частое действие: строка «Откуда — куда» сразу ведёт в поиск (заказчику — транспорт, остальным — грузы) */}
      {!teamDriver && (
        <Link to={role === 'customer' ? '/search/truck' : '/search/cargo'} className="card home-search">
          <Search size={19} />
          <span className="grow">{t('Откуда — куда')}</span>
          <span className="home-search-kind">{role === 'customer' ? t('Транспорт') : t('Груз')}</span>
        </Link>
      )}
      {/* главные действия роли: первая плитка — основная (синяя), точка — только когда есть новое */}
      <div className="home-acts">
        {acts.map((x, i) => (
          <Link key={x.to} to={x.to} className={`card act ${i === 0 ? 'main' : ''}`}>
            <span className={`act-ic ${i === 0 ? '' : tint(x.to)}`}>{x.icon}</span>
            <span>{x.label}</span>
            {/* число — только в нижнем меню и у колокольчика, здесь достаточно точки */}
            {!!x.n && <i className="new-dot" role="img" aria-label={t('Есть новое')} />}
          </Link>
        ))}
      </div>

      {/* водителю без ИП/ТОО и водителю из команды проверять нечего — компания им не нужна */}
      {c.verified !== 'verified' && !teamDriver && !(me!.user.role === 'driver' && !c.form) && (
        <Link to="/cabinet/profile" className="banner warn">
          <ShieldAlert size={20} />
          <div>
            <b>{c.verified === 'pending' ? t('Проверка компании идёт') : t('Подтвердите компанию')}</b>
            <span>{c.verified === 'pending' ? t('Модератор проверяет документы. Обычно это занимает до одного рабочего дня.') : t('Проверенным компаниям откликаются охотнее: укажите БИН и загрузите документы.')}</span>
          </div>
          <ArrowRight size={18} />
        </Link>
      )}

      {/* по отзыву тестеров (08.12.2026): пустой блок «рейсов нет» только занимал экран — блок появляется, когда рейс идёт
          (водителю из команды пустое состояние с подсказкой остаётся: его главная и есть рейс) */}
      {broker ? (jobs.data || []).some(openJob) && (
        <section>
          <div className="section-head">
            <h2>{t('Мои заказы на оформление')}</h2>
            <Link to="/cabinet/trips">{t('Все заказы')} <ArrowRight size={15} /></Link>
          </div>
            <div className="list">
              {jobs.data!.filter(openJob).slice(0, 3).map((j) => (
                <Link key={j.id} to="/cabinet/trips" className="card trip-card">
                  <div className="row between wrap">
                    <b className="trip-route"><RouteTitle points={j.points} /></b>
                    <span className="status sent">{t(JOB_L[j.status])}</span>
                  </div>
                  <div className="muted small">{t('Заказчик')}: {j.other.name}{j.price ? ` · ${money(j.price, j.currency)}` : ''}</div>
                </Link>
              ))}
            </div>
        </section>
      ) : (active || teamDriver) && (
      <section>
        <div className="section-head">
          <h2>{teamDriver ? t('Ваш рейс') : t('Активный рейс')}</h2>
          <Link to="/cabinet/trips">{t('Все рейсы')} <ArrowRight size={15} /></Link>
        </div>
        {active ? <TripSummary trip={active} /> : trips.loading ? <Loading /> : (
          <div className="card">
            <Empty icon={<Truck size={26} />} title={t('Активных рейсов нет')} text={t('Рейс появится здесь, когда компания назначит вас водителем.')} />
          </div>
        )}
      </section>
      )}

      {/* шесть плиток сервисов свёрнуты в одну строку (отзыв тестеров 08.12.2026); те же пункты — в меню */}
      <details className="card home-more">
        <summary>
          <span className="act-ic blue"><LayoutGrid size={18} /></span>
          <span className="grow">
            <b>{t('Сервисы')}</b>
            <span className="muted small">{services.map((x, i) => (i ? x.label.toLowerCase() : x.label)).join(', ')}</span>
          </span>
          <ChevronDown size={18} className="home-more-chev" />
        </summary>
      <nav className="quick" aria-label={t('Сервисы')}>
        {services.map((x) => <Link key={x.to} to={x.to}>{x.icon}<b>{x.label}</b><span>{x.sub}</span></Link>)}
      </nav>
      </details>

      {role === 'driver' && !teamDriver && (
        <Link to="/relocation?tab=profile" className="banner">
          <CarFront size={20} />
          <div><b>{t('Подработка перегонщиком')}</b><span>{t('Отметьте права и город — пришлём заявки на перегон машин и техники рядом с вами.')}</span></div>
          <ArrowRight size={18} />
        </Link>
      )}
      {role === 'driver' && (
        <Link to="/jobs" className="banner">
          <Briefcase size={20} />
          <div><b>{t('Работа для водителей')}</b><span>{t('Вакансии перевозчиков и ваше резюме — во вкладке «Работа».')}</span></div>
          <ArrowRight size={18} />
        </Link>
      )}

      {rec.loading && <Loading />}
      {rec.data?.map((group) => (
        <section key={group.kind}>
          <div className="section-head">
            <h2>{group.kind === 'cargo' ? t('Рекомендуемые грузы') : t('Рекомендуемый транспорт')}</h2>
            <Link to={`/search/${group.kind}`}>{t('Весь поиск')} <ArrowRight size={15} /></Link>
          </div>
          {group.items.some((i) => i.match) && <p className="muted small">{t('Сначала показаны объявления, подобранные под ваши активные объявления по маршруту, датам и вместимости.')}</p>}
          <div className="list rec-list">
            {group.items.map((l) => <ListingCard key={l.id} l={l} onChange={rec.reload} hideKind />)}
            {group.items.length === 0 && <div className="card"><Empty title={t('Пока нет подходящих объявлений')} /></div>}
          </div>
        </section>
      ))}
    </div>
  );
}

/** Заказ брокера на таможенное оформление — для блока на главной. */
interface BrokerJobBrief { id: number; points: string[]; status: string; price: number | null; currency: string; other: { name: string } }
const JOB_L: Record<string, string> = { active: 'Брокер оформляет', done: 'Ждёт подтверждения' };
const openJob = (j: BrokerJobBrief) => j.status === 'active' || j.status === 'done';
