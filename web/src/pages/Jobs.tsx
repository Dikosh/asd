// «Работа»: все участники по городам (логисты, перевозчики, водители, брокеры, перегонщики), перегон машин,
// вакансии и резюме для любой роли. Связь — по телефону или в WhatsApp.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Briefcase, CarFront, ChevronRight, FileCheck2, MapPin, Megaphone, Phone, Plus, Trash2, Truck, UserPlus, UserRound, Users } from 'lucide-react';
import { api, fmtDate, t, useApp, useLoad, WORK_ROLES } from '../core';
import { CitySelect, Empty, Field, Loading, Modal, SampleChip, Tabs } from '../ui';
import { ContactButtons } from '../listing';
import { ReviewsModal, ScoreChip } from '../reviews';

const blank = { title: '', cityId: null as string | null, vehicle: '', licenseCats: '', experience: '', salary: '', dateFrom: '', description: '' };

/** Кого ищут и кем работают — подсказки в форме вакансии и резюме. */
const JOBS: Record<string, string> = { driver: 'Водитель', relocator: 'Перегонщик', logist: 'Логист', forwarder: 'Экспедитор', broker: 'Таможенный брокер' };
/** Права, стаж за рулём и транспорт — только водителю и перегонщику. */
const driving = (job: string) => ['', 'driver', 'relocator'].includes(job);
/** Резюме водителя: только таких добавляют в «Сотрудники» — это список водителей для рейсов. Старые резюме — все водительские. */
const driverJob = (j: any) => !!j.licenseCats || /водител|перегон|driver|жүргізуші|司机/i.test(j.title || '');
const ROLE_ICON: Record<string, typeof Users> = { logist: Users, carrier: Truck, driver: UserRound, broker: FileCheck2 };

export default function JobsPage() {
  const { me, act, cityName } = useApp();
  const [reviewsOf, setReviewsOf] = useState<{ id: number; name: string } | null>(null);
  const [kind, setKind] = useState(me!.user.role === 'driver' ? 'vacancy' : 'resume');
  const [city, setCity] = useState<string | null>(null);
  const [job, setJob] = useState('');
  const [form, setForm] = useState<(typeof blank & { kind: string }) | null>(null);
  const { data, loading, reload } = useLoad(() => api<any[]>(`/jobs?kind=${kind}${city ? `&city=${city}` : ''}`), [kind, city]);
  const set = (p: Partial<typeof blank>) => setForm((f) => f && { ...f, ...p });
  const open = (k: 'vacancy' | 'resume') => { setJob(''); setForm({ ...blank, cityId: city, kind: k }); };
  // своё название не затираем — подставляем, только если поле пустое или там прошлая подсказка
  const pickJob = (k: string) => {
    const cur = form!.title.trim();
    if (!cur || (job && cur === t(JOBS[job]))) set({ title: t(JOBS[k]) });
    setJob(k);
  };
  const save = async () => {
    const car = driving(job);
    const body = {
      ...form, vehicle: car ? form!.vehicle : '', licenseCats: car ? form!.licenseCats : '',
      experience: !car || form!.experience === '' ? null : Number(form!.experience), dateFrom: form!.dateFrom || null,
    };
    if (await act(() => api('/jobs', 'POST', body), form!.kind === 'vacancy' ? t('Вакансия размещена') : t('Резюме размещено'))) {
      setKind(form!.kind);
      if (city && form!.cityId !== city) setCity(form!.cityId);
      setForm(null);
      reload();
    }
  };
  const [hired, setHired] = useState<number[]>([]);
  // номера сверх дневного счёта списка открываются по одному — кнопкой
  const [phones, setPhones] = useState<Record<number, string>>({});
  const showPhone = (j: any) =>
    act(async () => {
      const { phone } = await api<{ phone: string }>(`/jobs/${j.id}/phone`, 'POST');
      setPhones((x) => ({ ...x, [j.id]: phone }));
    });
  const hire = async (j: any) =>
    (await act(() => api('/employees', 'POST', { name: j.userName, phone: j.phone || phones[j.id], position: t('Водитель'), licenseCats: j.licenseCats, experience: j.experience }), t('Добавлен в «Сотрудники»'))) && setHired((x) => [...x, j.id]);
  const isVac = form?.kind === 'vacancy';
  // водителю не показываем действия работодателя
  const isDriver = me!.user.role === 'driver';
  // водитель из команды смотрит вакансии, но резюме и заявки на перегон — не его раздел
  const teamDriver = me!.user.companyRole === 'driver';
  const canHire = !isDriver && me!.user.companyRole === 'owner';

  return (
    <div className="stack">
      <div className="page-head">
        <h1 className="page-title">{t('Работа')}</h1>
      </div>
      <p className="muted">{t('Найдите нужного человека в своём городе или разместите вакансию.')}</p>
      {/* все роли на виду: каждая открывает список участников с выбором города */}
      <nav className="card work-roles" aria-label={t('Все участники')}>
        {Object.entries(WORK_ROLES).map(([k, [title, sub]]) => {
          const Icon = ROLE_ICON[k];
          return <Link key={k} to={`/cabinet/catalog?kind=${k}`}><Icon size={22} /><span><b>{t(title)}</b><small>{t(sub)}</small></span><ChevronRight size={18} /></Link>;
        })}
        {!teamDriver && <Link to="/relocation?tab=drivers"><CarFront size={22} /><span><b>{t('Перегонщики')}</b><small>{t('Пригонят машину или технику своим ходом')}</small></span><ChevronRight size={18} /></Link>}
      </nav>
      {/* перегон машин живёт здесь, в «Работе»: заявки на перегон и подработка перегонщиком */}
      {!teamDriver && (
        <Link to="/relocation" className="banner">
          <CarFront size={20} />
          <div><b>{t('Перегон машин и техники')}</b><span>{t('Заявки на перегон своим ходом и подработка перегонщиком')}</span></div>
          <ArrowRight size={18} />
        </Link>
      )}
      <div className="page-head">
        <h2>{t('Вакансии и резюме')}</h2>
        {/* город из фильтра подставляем сразу: иначе объявление «пропадает» из отфильтрованного списка */}
        <div className="row wrap">
          {!isDriver && <button className="btn primary" onClick={() => open('vacancy')}><Plus size={17} /> {t('Ищу сотрудника')}</button>}
          {!teamDriver && <button className={`btn ${isDriver ? 'primary' : 'soft'}`} onClick={() => open('resume')}><Plus size={17} /> {t('Ищу работу')}</button>}
        </div>
      </div>
      <div className="row wrap">
        <Link to="/services?cat=escort" className="btn soft"><Megaphone size={16} /> {t('Сопровождение негабарита')}</Link>
      </div>
      <div className="page-head">
        <Tabs value={kind} onChange={setKind} items={[{ value: 'vacancy', label: t('Вакансии') }, { value: 'resume', label: t('Резюме') }]} />
        <div className="city-filter"><CitySelect value={city} onChange={setCity} placeholder={t('Любой город')} /></div>
      </div>
      {loading ? <Loading /> : (
        <div className="list">
          {data?.map((j) => (
            <article className="card lcard" key={j.id}>
              <div className="lcard-top">
                <div>
                  <div className="lcard-title">{j.title}</div>
                  <div className="muted small">
                    {j.cityId && <><MapPin size={13} /> {cityName(j.cityId)} · </>}
                    {kind === 'vacancy' ? <Link to={`/company/${j.companyId}`}>{j.companyName}</Link> : j.userName} · {fmtDate(j.createdAt)}
                  </div>
                </div>
                {j.salary && <div className="rate"><b>{j.salary}</b></div>}
              </div>
              <div className="chips">
                {j.sample && <SampleChip />}
                {kind === 'resume' && <ScoreChip s={j.driver} onClick={() => setReviewsOf({ id: j.id, name: j.userName })} />}
                {j.vehicle && <span className="chip strong">{j.vehicle}</span>}
                {j.licenseCats && <span className="chip">{t('Категории')}: {j.licenseCats}</span>}
                {j.experience != null && <span className="chip">{kind === 'vacancy' ? t('стаж от {n} г.', { n: j.experience }) : t('стаж {n} г.', { n: j.experience })}</span>}
                {j.dateFrom && <span className="chip light">{t('с {d}', { d: fmtDate(j.dateFrom) })}</span>}
              </div>
              {j.description && <p className="desc full">{j.description}</p>}
              <div className="lcard-foot">
                <span />
                <div className="row wrap">
                  {j.mine ? (
                    <button className="btn ghost" onClick={async () => confirm(t('Снять объявление?')) && (await act(() => api(`/jobs/${j.id}`, 'DELETE'), t('Объявление снято'))) && reload()}><Trash2 size={16} /> {t('Снять')}</button>
                  ) : j.sample ? (
                    <span className="muted small">{t('Это пример: так выглядит объявление. Откликнуться на него нельзя.')}</span>
                  ) : (
                    <>
                      {j.phoneHidden && !phones[j.id]
                        ? <button className="btn soft" onClick={() => showPhone(j)}><Phone size={16} /> {t('Показать телефон')}</button>
                        : (j.phone || phones[j.id]) && <ContactButtons full phone={j.phone || phones[j.id]} text={`${t('Здравствуйте! Пишу по объявлению на Ovi')}: ${j.title}`} />}
                      {kind === 'resume' && canHire && driverJob(j) && <button className="btn soft" disabled={hired.includes(j.id)} onClick={() => hire(j)}><UserPlus size={16} /> {t('В сотрудники')}</button>}
                    </>
                  )}
                </div>
              </div>
            </article>
          ))}
          {data?.length === 0 && <div className="card"><Empty icon={<Briefcase size={26} />} title={kind === 'vacancy' ? t('Вакансий пока нет') : t('Резюме пока нет')} text={t('Разместите своё объявление — это бесплатно.')} /></div>}
        </div>
      )}

      {reviewsOf && <ReviewsModal title={t('Отзывы о водителе {name}', { name: reviewsOf.name })} url={`/jobs/${reviewsOf.id}/reviews`} onClose={() => setReviewsOf(null)} />}
      {form && (
        <Modal title={isVac ? t('Вакансия: ищу сотрудника') : t('Резюме: ищу работу')} onClose={() => setForm(null)}>
          <div className="chips-select">
            {Object.entries(JOBS).map(([k, label]) => (
              <button type="button" key={k} className={`chip-btn ${job === k ? 'on' : ''}`} aria-pressed={job === k} onClick={() => pickJob(k)}>{t(label)}</button>
            ))}
          </div>
          <Field label={isVac ? t('Кого ищете') : t('Кто вы')}>
            <input value={form.title} onChange={(e) => set({ title: e.target.value })} maxLength={120} placeholder={isVac ? t('Водитель CE на рефрижератор') : t('Водитель CE, стаж 10 лет')} />
          </Field>
          <div className="grid2">
            <Field label={t('Город')} hint={form.cityId ? undefined : t('Обязательно — по городу ищут работу и водителей')}><CitySelect value={form.cityId} onChange={(v) => set({ cityId: v })} /></Field>
            {driving(job) && <Field label={isVac ? t('Транспорт') : t('На чём работал')}><input value={form.vehicle} onChange={(e) => set({ vehicle: e.target.value })} placeholder={t('Volvo FH, тент 20 т')} /></Field>}
            {driving(job) && <Field label={t('Категории прав')}><input value={form.licenseCats} onChange={(e) => set({ licenseCats: e.target.value })} placeholder="C, CE" /></Field>}
            {driving(job) && <Field label={isVac ? t('Стаж от, лет') : t('Стаж, лет')}><input inputMode="numeric" value={form.experience} onChange={(e) => set({ experience: e.target.value.replace(/\D/g, '') })} /></Field>}
            <Field label={isVac ? t('Зарплата') : t('Ожидания по оплате')}><input value={form.salary} onChange={(e) => set({ salary: e.target.value })} placeholder={t('от 500 000 ₸')} /></Field>
            <Field label={t('Дата выхода')}><input type="date" value={form.dateFrom} onChange={(e) => set({ dateFrom: e.target.value })} /></Field>
          </div>
          <Field label={isVac ? t('Требования и условия') : t('Опыт и навыки')}><textarea rows={4} value={form.description} onChange={(e) => set({ description: e.target.value })} maxLength={2000} /></Field>
          <p className="muted small">{t('В объявлении будет показан ваш номер {phone} — с вами свяжутся по телефону или в WhatsApp.', { phone: me!.user.phone })}</p>
          <div className="row end">
            <button className="btn ghost" onClick={() => setForm(null)}>{t('Отмена')}</button>
            <button className="btn primary" disabled={form.title.trim().length < 3 || !form.cityId} onClick={save}>{t('Разместить')}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
